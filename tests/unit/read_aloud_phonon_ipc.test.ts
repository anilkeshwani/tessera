import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadableEngine } from '../../electron/readAloud/engineFiles';
import { MODEL_ROUTE, registerReadAloudIpc, type DownloadableStatus, type ReadAloudMain } from '../../electron/readAloud/ipc';
import { MODEL_ROUTE as RENDERER_ROUTE } from '../../src/features/readAloud/engines/phonon/engine';

// An engine that runs in the app window: the main process downloads its files and serves them to
// the window, with no lab folder and on either processor type.

const REVISION = '1'.repeat(40);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const content: Record<string, Buffer> = {
  'model.q8.gguf': Buffer.alloc(200_000, 3),
  'voices/abc.safetensors': Buffer.from('voice bytes'),
};
const totalBytes = Object.values(content).reduce((n, b) => n + b.length, 0);

/** The status of a route answer, with its body released so no file handle outlives the test. */
async function statusOf(ipc: ReadAloudMain, url: string, method?: string): Promise<number> {
  const res = await ipc.modelFile(url, method);
  await res.body?.cancel();
  return res.status;
}

describe('a renderer engine in the main process', () => {
  let root: string;
  let base: string;
  let seen: string[];
  let server: ReturnType<typeof createServer>;
  const ipcs: ReadAloudMain[] = [];

  beforeEach(async (ctx) => {
    root = await mkdtemp(path.join(os.tmpdir(), 'tessera-test-phonon-'));
    ctx.onTestFinished(() => rm(root, { recursive: true, force: true }));
    seen = [];
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      seen.push(req.url ?? '');
      const body = content[(req.url ?? '').replace(`/test/repo/resolve/${REVISION}/`, '')];
      if (!body) return void res.writeHead(404).end();
      res.writeHead(200, { 'Content-Length': body.length }).end(body);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await Promise.all(ipcs.splice(0).map((ipc) => ipc.dispose()));
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  });

  const folder = (dir: string) => ({ dir, repo: 'test/repo', revision: REVISION, baseUrl: base, files: Object.entries(content).map(([name, body]): [string, number, string] => [name, body.length, sha(body)]) });
  const engines = (): Record<string, DownloadableEngine> => ({
    phonon: { arch: ['arm64', 'x64'], renderer: true, runsWith: [], folders: [folder('phonon-x')] },
    'kitten-nano': { arch: ['arm64'], runsWith: ['light-kitten-nano'], folders: [folder('kitten-x')] },
  });

  /** No voice lab at all, as on a Mac whose user never chose a folder. */
  function setup(arch = 'x64') {
    const invoke = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: vi.fn() }) as unknown as WebContents;
    const ipc = registerReadAloudIpc({
      handle<A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
        invoke.set(channel, (event, ...args) => fn(event, ...(args as A)));
      },
      on: vi.fn(),
      userData: path.join(root, 'Application Support', 'user-data'),
      downloadable: { engines: engines(), allowHttpLoopback: true, arch },
    });
    ipcs.push(ipc);
    const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!({ sender } as IpcMainInvokeEvent, ...args);
    const status = async () => Object.fromEntries(((await call('downloadable')) as DownloadableStatus[]).map((s) => [s.engineId, s]));
    return { ipc, call, status, modelDir: path.join(root, 'Application Support', 'user-data', 'read-aloud', 'models', 'phonon') };
  }

  it('uses the same route as the engine in the window', () => {
    expect(RENDERER_ROUTE).toBe(MODEL_ROUTE);
  });

  it('lists it as runnable on an Intel Mac with no lab folder, beside engines that are not for this Mac', async () => {
    const { call, status } = setup('x64');
    const s = await status();
    expect(s.phonon).toMatchObject({ supported: true, runtime: true, reason: undefined, complete: false, totalBytes, presentBytes: 0 });
    expect(s['kitten-nano']).toMatchObject({ supported: false, runtime: false, reason: 'Not for this Mac: it needs Apple silicon.' });
    expect(await call('engines')).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('lists it on Apple silicon too, where the other engines still need a lab folder', async () => {
    const s = await setup('arm64').status();
    expect(s.phonon).toMatchObject({ supported: true, runtime: true, reason: undefined });
    expect(s['kitten-nano']).toMatchObject({ supported: true, runtime: false, reason: 'No chosen voice lab folder can run this engine.' });
  });

  it('downloads without a lab folder, then offers the engine and refuses to start a helper for it', async () => {
    const { call, status } = setup();
    await call('download', 'phonon');
    expect((await status()).phonon).toMatchObject({ complete: true, presentBytes: totalBytes, runtime: true });
    expect(await call('engines')).toEqual(['phonon']);
    expect(seen.sort()).toEqual(Object.keys(content).map((f) => `/test/repo/resolve/${REVISION}/${f}`).sort());
    await expect(call('load', 'phonon')).rejects.toThrow('This engine runs in the app window');
    await expect(call('download', 'kitten-nano')).rejects.toThrow('Not for this Mac');
  });

  it('serves a verified file with its length, and nothing before the download or after a removal', async () => {
    const { ipc, call } = setup();
    const url = `${MODEL_ROUTE}phonon/phonon-x/model.q8.gguf`;
    expect(await statusOf(ipc, url)).toBe(404);
    await call('download', 'phonon');

    const res = await ipc.modelFile(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(content['model.q8.gguf'].length));
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(Buffer.from(await res.arrayBuffer()).equals(content['model.q8.gguf'])).toBe(true);
    expect(Buffer.from(await (await ipc.modelFile(`${MODEL_ROUTE}phonon/phonon-x/voices/abc.safetensors`)).arrayBuffer()).toString()).toBe('voice bytes');

    const head = await ipc.modelFile(url, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(content['model.q8.gguf'].length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    await call('remove-files', 'phonon');
    expect(await statusOf(ipc, url)).toBe(404);
    expect(await call('engines')).toEqual([]);
  });

  it('serves only declared files of a renderer engine, by GET or HEAD', async () => {
    const { ipc, call, modelDir } = setup('arm64');
    await call('download', 'phonon');
    await writeFile(path.join(modelDir, 'phonon-x', 'extra.bin'), 'not declared');
    await writeFile(path.join(root, 'outside.txt'), 'outside');
    await symlink(path.join(root, 'outside.txt'), path.join(modelDir, 'phonon-x', 'link.txt'));
    const refused = [
      `${MODEL_ROUTE}phonon/phonon-x/extra.bin`,
      `${MODEL_ROUTE}phonon/phonon-x/link.txt`,
      `${MODEL_ROUTE}phonon/verified.json`,
      `${MODEL_ROUTE}phonon/phonon-x/../verified.json`,
      `${MODEL_ROUTE}phonon/../../../outside.txt`,
      `${MODEL_ROUTE}phonon/phonon-x/%2e%2e/verified.json`,
      `${MODEL_ROUTE}phonon/`,
      `${MODEL_ROUTE}PHONON/phonon-x/model.q8.gguf`,
      `${MODEL_ROUTE}kitten-nano/kitten-x/model.q8.gguf`,
      `${MODEL_ROUTE}system/x`,
      `/read-aloud-models/phonon/phonon-x/model.q8.gguf`,
    ];
    for (const url of refused) expect(await statusOf(ipc, url), url).toBe(404);
    expect(await statusOf(ipc, `${MODEL_ROUTE}phonon/phonon-x/model.q8.gguf`, 'POST')).toBe(404);
    expect(await statusOf(ipc, `${MODEL_ROUTE}phonon/phonon-x/model.q8.gguf`)).toBe(200);
  });

  it('stops serving a file that was changed on disk', async () => {
    const { ipc, call, modelDir } = setup();
    await call('download', 'phonon');
    await writeFile(path.join(modelDir, 'phonon-x', 'model.q8.gguf'), 'shorter');
    expect(await statusOf(ipc, `${MODEL_ROUTE}phonon/phonon-x/model.q8.gguf`)).toBe(404);
  });

  it('does not follow a link put in a verified file\'s place', async () => {
    const { ipc, call, modelDir } = setup();
    await call('download', 'phonon');
    const voice = path.join(modelDir, 'phonon-x', 'voices', 'abc.safetensors');
    await rename(voice, path.join(root, 'moved.bin'));
    await symlink(path.join(root, 'moved.bin'), voice);
    expect(await statusOf(ipc, `${MODEL_ROUTE}phonon/phonon-x/voices/abc.safetensors`)).toBe(404);
  });
});
