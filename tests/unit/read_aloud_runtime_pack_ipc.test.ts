import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadableEngine } from '../../electron/readAloud/engineFiles';
import { macOSMajor, registerReadAloudIpc, type DownloadableStatus } from '../../electron/readAloud/ipc';
import type { EngineRuntime, RuntimePart } from '../../electron/readAloud/runtimePacks';
import { makeTarGz, makeZip } from './helpers/read_aloud_archives';

/**
 * A downloadable engine with a runtime pack, from Download to speech, with no voice lab folder.
 * Model files and pack archives come from a loopback server. The pack's "Python" is a Node script
 * that reports how it was started and then runs the fake helper, under the real sandbox profile.
 */

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fakeHelper = path.join(repo, 'tests/fixtures/readAloud/fake_helper.mjs');
const ID = 'kitten-nano';
const OTHER = 'kitten-mini';
const REVISION = '0'.repeat(40);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const model: Record<string, Buffer> = {
  'config.json': Buffer.from('{"synthetic":true}\n'),
  'model.bin': Buffer.alloc(100_000, 7),
};
const modelBytes = Object.values(model).reduce((n, b) => n + b.length, 0);

describe('runtime packs in the main process', () => {
  let root: string;
  let userData: string;
  let helperDir: string;
  let base: string;
  let seen: string[];
  let corrupt: string | undefined;
  let server: ReturnType<typeof createServer>;
  let archives: Record<string, Buffer>;
  let parts: Record<string, RuntimePart>;
  const ipcs: { dispose(): Promise<void> }[] = [];

  function serve(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? '';
    seen.push(url);
    const name = url.split('/').pop() ?? '';
    let body = url.startsWith('/test/repo/resolve/') ? model[name] : archives[name];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    if (name === corrupt) body = Buffer.alloc(body.length, 9);
    res.writeHead(200, { 'Content-Length': body.length }).end(body);
  }

  const part = (name: string, kind: 'python' | 'wheel', bytes: Buffer, files: number, unpackedBytes: number): RuntimePart => {
    archives[name] = bytes;
    return { name: name.replace(/\..*$/, ''), version: '1.0', kind, url: `${base}/files/${name}`, bytes: bytes.length, sha256: sha(bytes), files, unpackedBytes, license: 'MIT' };
  };

  beforeEach(async (ctx) => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tessera-test-pack-ipc-')));
    ctx.onTestFinished(() => rm(root, { recursive: true, force: true }));
    seen = [];
    corrupt = undefined;
    archives = {};
    server = createServer(serve);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address');
    base = `http://127.0.0.1:${address.port}`;

    // The helper code that ships with the app: here the fake helper, started by the shim below.
    helperDir = path.join(root, 'app', 'voice-lab');
    await mkdir(helperDir, { recursive: true });
    await copyFile(fakeHelper, path.join(helperDir, 'fake_helper.mjs'));
    await writeFile(path.join(helperDir, 'tessera_voice_helper.py'), '');
    const shim = [
      `#!${process.execPath}`,
      `const at = (flag) => process.argv[process.argv.indexOf(flag) + 1];`,
      `const frame = (header) => { const json = Buffer.from(JSON.stringify(header)); const prefix = Buffer.alloc(8); prefix.writeUInt32LE(json.length); process.stdout.write(Buffer.concat([prefix, json])); };`,
      // One frame per argument: the host cuts long log lines.
      `for (const arg of process.argv.slice(2)) frame({ t: 'log', message: 'arg:' + arg });`,
      `frame({ t: 'log', message: 'cwd:' + process.cwd() });`,
      `frame({ t: 'log', message: 'pid:' + process.pid });`,
      `process.argv = [process.argv[0], process.argv[1], at('--id')];`,
      `import(${JSON.stringify(pathToFileURL(path.join(helperDir, 'fake_helper.mjs')).href)});`,
      '',
    ].join('\n');
    const python = makeTarGz([
      { name: 'python/bin/python3.12', data: shim, mode: 0o755 },
      { name: 'python/bin/python3', type: '2', link: 'python3.12' },
      { name: 'python/bin/pip3', data: 'pip', mode: 0o755 },
      { name: 'python/lib/python3.12/os.py', data: '' },
      { name: 'python/lib/python3.12/site-packages/pip/__init__.py', data: '' },
    ]);
    parts = {
      'cpython-test': part('cpython.tar.gz', 'python', python, 5, shim.length + 3),
      'shared-1-0': part('shared.whl', 'wheel', makeZip([{ name: 'shared/__init__.py', data: 'x = 1\n' }]), 1, 6),
      'nano-only-1-0': part('nano_only.whl', 'wheel', makeZip([{ name: 'nano_only.py', data: 'n = 1\n' }, { name: 'nano_only-1.0.data/scripts/tool', data: '#!/bin/sh\n' }]), 2, 16),
    };
    // The real folder sits under "Application Support", so the path holds a space here too.
    userData = path.join(root, 'Application Support', 'user-data');
  });

  afterEach(async () => {
    await Promise.all(ipcs.splice(0).map((ipc) => ipc.dispose()));
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  });

  const engine = (dir: string): DownloadableEngine => ({
    arch: ['arm64'],
    runsWith: [],
    folders: [{ dir, repo: 'test/repo', revision: REVISION, baseUrl: base, files: Object.entries(model).map(([name, body]) => [name, body.length, sha(body)]) }],
  });
  const runtime = (wheels: string[]): EngineRuntime => ({ arch: ['arm64'], minMacOS: 14, python: 'cpython-test', wheels, helperEngine: 'kitten', notices: ['A license note.'] });
  const packBytes = (ids: string[]) => ids.reduce((n, id) => n + parts[id].bytes, 0);

  function setup(opts: { arch?: string; macOS?: number } = {}) {
    const invoke = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const send = vi.fn();
    const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send }) as unknown as WebContents;
    const logs: string[] = [];
    const ipc = registerReadAloudIpc({
      handle<A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
        invoke.set(channel, (event, ...args) => fn(event, ...(args as A)));
      },
      on: vi.fn(),
      userData,
      voiceLab: { helperDir, chooseFolder: async () => null, testRuntime: process.execPath },
      log: (line) => logs.push(line),
      downloadable: {
        engines: { [ID]: engine('nano'), [OTHER]: engine('mini') },
        allowHttpLoopback: true, arch: opts.arch ?? 'arm64', macOS: opts.macOS ?? 15,
        runtimes: { parts, engines: { [ID]: runtime(['shared-1-0', 'nano-only-1-0']), [OTHER]: runtime(['shared-1-0']) } },
      },
    });
    ipcs.push(ipc);
    const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!({ sender } as IpcMainInvokeEvent, ...args);
    const status = async (id = ID) => ((await call('downloadable')) as DownloadableStatus[]).find((s) => s.engineId === id)!;
    const offers = async () => (await call('engines')) as string[];
    const waitForEvent = (rid: string, payload: unknown) => vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('tessera:read-aloud-event', rid, payload);
    }, { timeout: 5000, interval: 10 });
    const partsDir = path.join(userData, 'read-aloud', 'runtime', 'parts');
    return { ipc, call, send, logs, status, offers, waitForEvent, partsDir };
  }

  it('lists the engine with its runtime parts before anything is downloaded, with no lab folder', async () => {
    const { status, offers } = setup();
    const all = ['cpython-test', 'shared-1-0', 'nano-only-1-0'];
    expect(await status()).toEqual({
      engineId: ID, supported: true, runtime: true, reason: undefined, complete: false, downloading: false,
      totalBytes: modelBytes + packBytes(all), modelBytes, presentBytes: 0, partialBytes: 0,
      sources: [{ name: 'test/repo', url: `https://huggingface.co/test/repo/tree/${REVISION}`, files: 2, bytes: modelBytes }],
      runtimeParts: [
        { name: 'cpython', version: '1.0', license: 'MIT', url: `${base}/files/cpython.tar.gz`, bytes: parts['cpython-test'].bytes, unpackedBytes: parts['cpython-test'].unpackedBytes, installed: false, shared: true },
        { name: 'shared', version: '1.0', license: 'MIT', url: `${base}/files/shared.whl`, bytes: parts['shared-1-0'].bytes, unpackedBytes: 6, installed: false, shared: true },
        { name: 'nano_only', version: '1.0', license: 'MIT', url: `${base}/files/nano_only.whl`, bytes: parts['nano-only-1-0'].bytes, unpackedBytes: 16, installed: false, shared: false },
      ],
      notices: ['A license note.'],
    });
    expect(await offers()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('downloads the model and the pack on request, reports one progress figure and then offers the engine', async () => {
    const { call, send, status, offers, partsDir } = setup();
    await call('download', ID);
    const total = modelBytes + packBytes(['cpython-test', 'shared-1-0', 'nano-only-1-0']);
    const progress = send.mock.calls.filter(([channel]) => channel === 'tessera:read-aloud-progress').map(([, p]) => p as { overallReceived: number; overallTotal: number });
    expect(progress.every((p) => p.overallTotal === total)).toBe(true);
    expect(progress.at(-1)!.overallReceived).toBe(total);
    for (let i = 1; i < progress.length; i++) expect(progress[i].overallReceived).toBeGreaterThanOrEqual(progress[i - 1].overallReceived);
    expect((await readdir(partsDir)).sort()).toEqual(['cpython-test', 'nano-only-1-0', 'shared-1-0']);
    // Unpacked, never installed: no pip, no link, no wheel script.
    expect((await readdir(path.join(partsDir, 'cpython-test', 'content', 'python', 'bin')))).toEqual(['python3.12']);
    expect(await readdir(path.join(partsDir, 'cpython-test', 'content', 'python', 'lib', 'python3.12'))).toEqual(['os.py']);
    expect(await readdir(path.join(partsDir, 'nano-only-1-0', 'content'))).toEqual(['nano_only.py']);
    await expect(readdir(path.join(userData, 'read-aloud', 'runtime', 'archives'))).resolves.toEqual([]);
    const s = await status();
    expect(s).toMatchObject({ complete: true, totalBytes: modelBytes, presentBytes: modelBytes, partialBytes: 0 });
    expect(s.runtimeParts!.every((p) => p.installed)).toBe(true);
    expect(await offers()).toEqual([ID]);
  });

  it('fetches only what a second engine still needs, and says so before the download', async () => {
    const { call, status } = setup();
    await call('download', ID);
    const second = await status(OTHER);
    expect(second.totalBytes).toBe(modelBytes);
    expect(second.runtimeParts!.map((p) => p.installed)).toEqual([true, true]);
    const before = seen.length;
    await call('download', OTHER);
    expect(seen.slice(before).every((url) => url.startsWith('/test/repo/resolve/'))).toBe(true);
    expect((await status(OTHER)).complete).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')('starts the pack interpreter isolated, under the sandbox, and speaks', async () => {
    const { ipc, call, logs, waitForEvent, partsDir } = setup();
    await call('download', ID);
    expect(await call('load', ID, 'low')).toEqual({ sampleRate: 16000, voices: expect.arrayContaining([expect.objectContaining({ id: 'low' })]) });
    const argv = logs.filter((l) => l.startsWith('arg:')).map((l) => l.slice('arg:'.length));
    const modelDir = await realpath(path.join(userData, 'read-aloud', 'models', ID, 'nano'));
    const real = await realpath(partsDir);
    expect(argv).toEqual([
      '-I', '-S', '-B', '-u', path.join(helperDir, 'tessera_voice_helper.py'), '--engine', 'kitten', '--model-dir', modelDir, '--id', ID,
      '--site', path.join(real, 'shared-1-0', 'content'), '--site', path.join(real, 'nano-only-1-0', 'content'),
    ]);

    await call('synthesize', 'r1', ID, 'one two three', 'low');
    await waitForEvent('r1', { type: 'done' });

    const probe = async (rid: string, text: string) => {
      await call('synthesize', rid, ID, text, 'low');
      await waitForEvent(rid, { type: 'done' });
      return logs.at(-1);
    };
    // It reads its model, its pack and nothing else; it writes only to its temp folder.
    expect(await probe('p1', `read-file:${path.join(modelDir, 'config.json')}`)).toBe('read:ok');
    expect(await probe('p2', `read-file:${path.join(real, 'shared-1-0', 'content', 'shared', '__init__.py')}`)).toBe('read:ok');
    await writeFile(path.join(root, 'private.txt'), 'private');
    expect(await probe('p3', `read-file:${path.join(root, 'private.txt')}`)).toMatch(/^read:denied/);
    expect(await probe('p4', `read-file:${path.join(real, '..', '..', 'models', OTHER)}`)).toMatch(/^read:denied/);
    expect(await probe('p5', `write-file:${path.join(real, 'shared-1-0', 'content', 'planted.py')}`)).toMatch(/^write:denied/);
    expect(await probe('p6', `write-file:${path.join(modelDir, 'planted.bin')}`)).toMatch(/^write:denied/);
    expect(await probe('p7', 'write-file:$TMPDIR/scratch.txt')).toBe('write:ok');
    expect(await probe('p8', 'probe-network')).toMatch(/^network:denied/);

    // A clean environment: nothing of the app's own, no proxy and no Python variable.
    await probe('p9', 'env');
    const env = JSON.parse(logs.at(-1)!) as string[];
    expect(env.filter((k) => /^PYTHON|proxy$|^ELECTRON|^npm_|^NODE/i.test(k))).toEqual([]);
    expect(env).toEqual(expect.arrayContaining(['HOME', 'TMPDIR', 'PATH', 'HF_HUB_OFFLINE']));
    const cwd = logs.find((l) => l.startsWith('cwd:'))!.slice('cwd:'.length);
    expect(cwd.startsWith(real)).toBe(false);

    const pid = Number(logs.find((l) => l.startsWith('pid:'))!.slice('pid:'.length));
    expect(() => process.kill(pid, 0)).not.toThrow();
    await ipc.dispose();
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  }, 30_000);

  it('leaves a pack archive that fails its checksum unpacked nowhere and does not offer the engine', async () => {
    corrupt = 'nano_only.whl';
    const { call, status, offers, partsDir } = setup();
    await expect(call('download', ID)).rejects.toThrow(/checksum mismatch/);
    expect((await readdir(partsDir)).sort()).toEqual(['cpython-test', 'shared-1-0']);
    const s = await status();
    expect(s.complete).toBe(false);
    expect(s.totalBytes).toBe(modelBytes + parts['nano-only-1-0'].bytes);
    expect(await offers()).toEqual([]);
    await expect(call('load', ID, 'low')).rejects.toThrow('The runtime is not downloaded');
    corrupt = undefined;
    await call('download', ID);
    expect((await status()).complete).toBe(true);
  });

  it('removes an engine with the parts only it used, and the shared parts with the last engine', async () => {
    const { call, status, offers, partsDir } = setup();
    await call('download', ID);
    await call('download', OTHER);
    await call('remove-files', ID);
    expect((await readdir(partsDir)).sort()).toEqual(['cpython-test', 'shared-1-0']);
    expect(await offers()).toEqual([OTHER]);
    expect((await status()).totalBytes).toBe(modelBytes + parts['nano-only-1-0'].bytes);
    await call('remove-files', OTHER);
    expect(await readdir(partsDir)).toEqual([]);
    expect(await offers()).toEqual([]);
  });

  it.skipIf(process.platform !== 'darwin')('stops the running engine before its files and parts are removed', async () => {
    const { call, logs, partsDir } = setup();
    await call('download', ID);
    await call('load', ID, 'low');
    const pid = Number(logs.find((l) => l.startsWith('pid:'))!.slice('pid:'.length));
    await call('remove-files', ID);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    expect(await readdir(partsDir)).toEqual([]);
  }, 30_000);

  it('says "Not for this Mac" on an Intel Mac and downloads nothing', async () => {
    const { call, status, offers } = setup({ arch: 'x64' });
    expect(await status()).toMatchObject({ supported: false, runtime: false, reason: 'Not for this Mac: it needs Apple silicon.', runtimeParts: undefined });
    await expect(call('download', ID)).rejects.toThrow('Not for this Mac: it needs Apple silicon.');
    await expect(call('load', ID, 'low')).rejects.toThrow('Not for this Mac: it needs Apple silicon.');
    expect(await offers()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('says which macOS the pack needs on an older one and downloads nothing', async () => {
    const { call, status } = setup({ macOS: 13 });
    expect(await status()).toMatchObject({ supported: false, runtime: false, reason: 'Not for this Mac: it needs macOS 14 or later.' });
    await expect(call('download', ID)).rejects.toThrow('Not for this Mac: it needs macOS 14 or later.');
    expect(seen).toEqual([]);
  });

  it('reads the macOS version from the kernel version', () => {
    expect(macOSMajor('22.6.0')).toBe(13);
    expect(macOSMajor('23.0.0')).toBe(14);
    expect(macOSMajor('24.6.0')).toBe(15);
    expect(macOSMajor('25.6.0')).toBe(26);
  });
});
