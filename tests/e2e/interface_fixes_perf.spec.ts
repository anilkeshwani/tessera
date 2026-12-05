import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { expect, ORIGIN, test } from './harness';
import { pickTheme } from './skin_acceptance_support';

const LIB = readFileSync(join(process.cwd(), 'scripts/synthetic_vault_lib.mjs'), 'utf8').replace(/^export /gm, '');
const SEED = `${LIB}
onmessage = async () => {
  try {
    const top = await navigator.storage.getDirectory();
    const vaults = await top.getDirectoryHandle('vaults', { create: true });
    const root = await vaults.getDirectoryHandle('interface-perf', { create: true });
    const dirs = new Map([['', root]]);
    const dirOf = async (path) => {
      if (dirs.has(path)) return dirs.get(path);
      const split = path.lastIndexOf('/');
      const parent = await dirOf(split < 0 ? '' : path.slice(0, split));
      const dir = await parent.getDirectoryHandle(path.slice(split + 1), { create: true });
      dirs.set(path, dir);
      return dir;
    };
    const enc = new TextEncoder();
    for (const note of generateVault(10000, 7)) {
      const split = note.path.lastIndexOf('/');
      const dir = await dirOf(split < 0 ? '' : note.path.slice(0, split));
      const file = await dir.getFileHandle(note.path.slice(split + 1), { create: true });
      const handle = await file.createSyncAccessHandle();
      handle.truncate(0);
      handle.write(enc.encode(note.text));
      handle.close();
    }
    postMessage({ done: true });
  } catch (error) { postMessage({ error: String(error) }); }
};`;

test('@perf narrow concordance input and scrolling with 10,000 notes', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop' || process.env.TESSERA_SANDBOX === '1', 'Requires desktop Chromium with worker processes');
  test.setTimeout(240_000);
  const baseline = process.env.TESSERA_BASELINE_DIST;
  const changed = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');
  const builds = baseline ? [{ label: 'parent', dist: baseline }, { label: 'changed', dist: changed }] : [{ label: 'changed', dist: changed }];
  let distribution = changed;
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = extname(path) ? decodeURIComponent(path) : '/index.html';
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
    try { await route.fulfill({ body: readFileSync(join(distribution, file)), contentType: types[extname(file)] ?? 'application/octet-stream' }); }
    catch { await route.fulfill({ status: 404, body: 'not found' }); }
  });
  await page.route(`${ORIGIN}/__interface_seed`, (route) => route.fulfill({ body: '<!doctype html><title>Interface seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__interface_seed`);
  await page.evaluate(async (source) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    try {
      await new Promise<void>((resolve, reject) => {
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve();
        worker.onerror = reject;
        worker.postMessage(null);
      });
    } finally { worker.terminate(); URL.revokeObjectURL(url); }
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id: 'interface-perf', name: 'Synthetic interface vault', lastOpened: 0 }], lastOpenedId: 'interface-perf' }));
  }, SEED);
  for (let round = 0; round < 4; round++) for (const build of builds) {
    distribution = build.dist;
    await page.goto(ORIGIN);
    await page.waitForFunction(() => !!window.__tessera);
    const restored = await page.evaluate(() => performance.getEntriesByName('tessera:restored')[0].startTime - performance.getEntriesByName('tessera:main-start')[0].startTime);
    await page.evaluate(() => window.__tessera!.metadata.ready);
    await pickTheme(page, 'builtin:editorial');
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.workspace.openFile(app.vault.markdownFiles()[0].path, { state: { mode: 'live' } });
      (app.workspace as unknown as { setSidebarWidth(side: string, width: number): void }).setSidebarWidth('left', 260);
      app.workspace.revealPane('search');
      await app.search.search('lorem');
    });
    await page.locator('.sr-input-field').fill('lorem');
    await expect(page.locator('.sr.is-concordance .sr-match').first()).toBeVisible();
    expect(await page.evaluate(() => window.__tessera!.vault.markdownFiles().length)).toBe(10_000);
    const result = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>('.sr-input-field')!;
      const keys: number[] = [];
      for (let i = 0; i < 30; i++) {
        const start = performance.now();
        input.value = i % 2 ? 'lorem' : 'lore';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        void document.body.offsetHeight;
        keys.push(performance.now() - start);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const list = document.querySelector<HTMLElement>('.sr-list')!;
      list.scrollTop = 0;
      const gaps: number[] = [];
      let last = performance.now();
      for (let i = 0; i < 90; i++) {
        list.scrollTop += 300;
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        gaps.push(now - last);
        last = now;
      }
      keys.sort((a, b) => a - b);
      gaps.sort((a, b) => a - b);
      return { inputMedian: keys[15], inputP95: keys[28], scrollP95: gaps[85], renderedRows: list.querySelectorAll('.ps-vl-row').length };
    });
    console.log('CONCORDANCE_PERF ' + JSON.stringify({ label: `${build.label}-${round || 'warmup'}`, restored, ...result }));
    expect(result.renderedRows).toBeGreaterThan(0);
    expect(result.renderedRows).toBeLessThan(100);
  }
});
