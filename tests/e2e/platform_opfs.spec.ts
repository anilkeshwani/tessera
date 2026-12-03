import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';

const ORIGIN = 'http://localhost:4173';
const ROOT = process.cwd();

interface Bundles {
  page: string;
  worker: string;
}
let bundles: Bundles;

const test = base;

test.beforeAll(async () => {
  const common = { absWorkingDir: ROOT, bundle: true, write: false, format: 'esm' as const, target: 'es2022', alias: { '@': './src' } };
  const [page, worker] = await Promise.all([
    build({ ...common, entryPoints: ['tests/e2e/fixtures/opfs_fixture_entry.ts'] }),
    build({ ...common, entryPoints: ['src/platform/opfsWriter.worker.ts'] }),
  ]);
  bundles = { page: page.outputFiles![0].text, worker: worker.outputFiles![0].text };
});

// The fixture bundle is served as /fixture.js, so the worker URL (new URL('../../platform/opfsWriter.worker.ts', import.meta.url)) lands on /platform/opfsWriter.worker.ts.
async function routed(context: BrowserContext) {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>opfs</title><script type="module" src="/fixture.js"></script>' });
    if (pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundles.page });
    if (pathname.endsWith('opfsWriter.worker.ts')) return route.fulfill({ contentType: 'text/javascript', body: bundles.worker });
    return route.fulfill({ status: 404, body: 'not found' });
  });
}

async function freshPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__tessera' in window);
  return page;
}

type Mode = 'native' | 'worker-writes' | 'copy-rename';
const MODES: Mode[] = ['native', 'worker-writes', 'copy-rename'];

// One test, one page per mode: prototype patches are page-wide, and the sandbox-safe single-process
// Chromium cannot survive a second test's context in the same worker.
test('OpfsFS end to end', async ({ context }) => {
  await routed(context);
  for (const mode of MODES) {
    const page = await freshPage(context);
    const result = await page.evaluate(async (mode) => {
      const { OpfsFS } = (window as any).__tessera;
      // Simulate older engines: no createWritable (worker writes) or no move() (copy and delete).
      if (mode === 'worker-writes') delete (FileSystemFileHandle.prototype as any).createWritable;
      if (mode === 'copy-rename') for (const c of [FileSystemFileHandle, FileSystemDirectoryHandle]) delete (c.prototype as any).move;
      const id = `e2e-${mode}-${Math.random().toString(16).slice(2)}`;
      const fs = await OpfsFS.open(id, 'E2E');
      const out: Record<string, unknown> = {};

      await fs.writeText('Notes/一 first.md', '# héllo ✓');
      await fs.writeBinary('Attachments/pic.png', new Uint8Array([137, 80, 78, 71, 0, 255]));
      await fs.writeText('.obsidian/app.json', '{}');
      await fs.writeText('Notes/deep/er/third.md', 'three');
      await fs.mkdir('Empty/nested');
      await fs.writeText('Notes/一 first.md', '# overwritten and longer than before');

      out.text = await fs.readText('Notes/一 first.md');
      out.bin = Array.from(await fs.readBinary('Attachments/pic.png'));
      out.many = await fs.readTextMany(['Notes/deep/er/third.md', 'missing.md', 'Notes/一 first.md']);
      out.listAll = (await fs.listAll()).map((e: any) => `${e.stat.type}:${e.path}`).sort();
      out.listDot = (await fs.list('')).map((e: any) => e.path).sort();
      out.statFile = (await fs.stat('Attachments/pic.png'))?.size;
      out.statFolder = (await fs.stat('Empty'))?.type;
      out.statMissing = await fs.stat('nope/x');

      await fs.rename('Notes/deep', 'Moved/deep2');
      out.afterFolderMove = (await fs.listAll()).map((e: any) => e.path).filter((p: string) => p.includes('deep')).sort();
      out.movedContent = await fs.readText('Moved/deep2/er/third.md');
      await fs.rename('Attachments/pic.png', 'Attachments/renamed.png');
      out.afterFileMove = [await fs.stat('Attachments/pic.png'), (await fs.stat('Attachments/renamed.png'))?.size];
      out.renameOntoExisting = await fs.rename('Moved/deep2/er/third.md', 'Notes/一 first.md').then(() => 'ok', (e: Error) => e.message.split(':')[0]);
      out.renameIntoSelf = await fs.rename('Moved', 'Moved/inside').then(() => 'ok', (e: Error) => e.message.split(':')[0]);

      const url = await fs.resourceUrl('Attachments/renamed.png');
      const res = await fetch(url);
      out.url = { starts: url.startsWith('blob:'), type: res.headers.get('content-type'), bytes: Array.from(new Uint8Array(await res.arrayBuffer())) };
      out.urlSame = (await fs.resourceUrl('Attachments/renamed.png')) === url;
      await fs.writeBinary('Attachments/renamed.png', new Uint8Array([1, 2, 3]));
      out.urlAfterWrite = (await fs.resourceUrl('Attachments/renamed.png')) !== url;
      out.revoked = await fetch(url).then(() => 'still-works', () => 'revoked');

      await fs.remove('Notes');
      await fs.remove('Notes');
      out.afterRemove = (await fs.listAll()).map((e: any) => e.path).sort();
      out.rootRemove = await fs.remove('').then(() => 'ok', (e: Error) => e.message.split(':')[0]);
      out.readMissing = await fs.readText('Notes/一 first.md').then(() => 'ok', (e: Error) => e.message.split(':')[0]);

      // Large file round trip, over the worker-writer chunking boundary.
      const big = new Uint8Array(3 * 1024 * 1024 + 17).map((_, i) => i % 251);
      await fs.writeBinary('big.bin', big);
      const back = await fs.readBinary('big.bin');
      out.big = { size: back.length, same: back.every((v: number, i: number) => v === big[i]) };

      out.persist = typeof navigator.storage.persist;
      fs.dispose();
      await OpfsFS.destroy(id);
      return out;
    }, mode);

    expect(result.text).toBe('# overwritten and longer than before');
    expect(result.bin).toEqual([137, 80, 78, 71, 0, 255]);
    expect(result.many).toEqual(['three', null, '# overwritten and longer than before']);
    expect(result.listAll).toEqual([
      'file:Attachments/pic.png',
      'file:Notes/deep/er/third.md',
      'file:Notes/一 first.md',
      'folder:Attachments',
      'folder:Empty',
      'folder:Empty/nested',
      'folder:Notes',
      'folder:Notes/deep',
      'folder:Notes/deep/er',
    ]);
    expect(result.listDot).toEqual(['.obsidian', 'Attachments', 'Empty', 'Notes']);
    expect(result.statFile).toBe(6);
    expect(result.statFolder).toBe('folder');
    expect(result.statMissing).toBeNull();
    expect(result.afterFolderMove).toEqual(['Moved/deep2', 'Moved/deep2/er', 'Moved/deep2/er/third.md']);
    expect(result.movedContent).toBe('three');
    expect(result.afterFileMove).toEqual([null, 6]);
    expect(result.renameOntoExisting).toBe('EEXIST');
    expect(result.renameIntoSelf).toBe('EINVAL');
    expect(result.url).toEqual({ starts: true, type: 'image/png', bytes: [137, 80, 78, 71, 0, 255] });
    expect(result.urlSame).toBe(true);
    expect(result.urlAfterWrite).toBe(true);
    expect(result.afterRemove).toEqual(['Attachments', 'Attachments/renamed.png', 'Empty', 'Empty/nested', 'Moved', 'Moved/deep2', 'Moved/deep2/er', 'Moved/deep2/er/third.md']);
    expect(result.rootRemove).toBe('EINVAL');
    expect(result.readMissing).toBe('ENOENT');
    expect(result.big).toEqual({ size: 3 * 1024 * 1024 + 17, same: true });
    expect(result.persist).toBe('function');
    await page.close();
  }
});
