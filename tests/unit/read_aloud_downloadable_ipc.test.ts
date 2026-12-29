import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadableEngine } from '../../electron/readAloud/engineFiles';
import { HelperHost } from '../../electron/readAloud/helperHost';
import { registerReadAloudIpc, type DownloadableStatus, type HostFactory } from '../../electron/readAloud/ipc';
import { manifestEngine } from '../fixtures/readAloud/labManifest';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fakeHelper = path.join(repo, 'tests/fixtures/readAloud/fake_helper.mjs');
const testRuntime = process.execPath;
const ID = 'kitten-nano';
const NOT_FOR_THIS_MAC = 'Not for this Mac: it needs Apple silicon.';
const NO_RUNTIME = 'No chosen voice lab folder can run this engine.';
const REVISION = '0'.repeat(40);

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const content: Record<string, Buffer> = {
  'config.json': Buffer.from('{"synthetic":true}\n'),
  'onnx/model.bin': Buffer.alloc(300_000, 7),
};
const totalBytes = Object.values(content).reduce((n, b) => n + b.length, 0);

type Mode = 'normal' | 'corrupt' | 'stall' | 'refuse';
type Seen = { url: string; range?: string; authorization?: string };

function expectProcessGone(pid: number) {
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
}

/**
 * A lab environment laid out as uv makes one. Its interpreter is a Node script that reports its
 * arguments and process id as log frames, then runs the fake helper under the id it was given.
 */
async function addEnvironment(lab: string, name: string) {
  const prefix = path.join(path.dirname(lab), `cpython-${name}`);
  await mkdir(path.join(prefix, 'bin'), { recursive: true });
  await mkdir(path.join(prefix, 'lib', 'python3.13'), { recursive: true });
  await writeFile(path.join(prefix, 'lib', 'python3.13', 'os.py'), '');
  const interpreter = path.join(prefix, 'bin', 'python3.13');
  const helper = pathToFileURL(path.join(lab, 'helper', 'fake_helper.mjs')).href;
  const shim = [
    `#!${process.execPath}`,
    `const at = (flag) => process.argv[process.argv.indexOf(flag) + 1];`,
    `const frame = (header) => { const json = Buffer.from(JSON.stringify(header)); const prefix = Buffer.alloc(8); prefix.writeUInt32LE(json.length); process.stdout.write(Buffer.concat([prefix, json])); };`,
    `frame({ t: 'log', message: 'args:' + JSON.stringify({ modelDir: at('--model-dir'), id: at('--id') }) });`,
    `frame({ t: 'log', message: 'pid:' + process.pid });`,
    `process.argv = [process.argv[0], process.argv[1], at('--id')];`,
    `import(${JSON.stringify(helper)});`,
    '',
  ].join('\n');
  await writeFile(interpreter, shim, { mode: 0o755 });
  const root = path.join(lab, 'env', name);
  await mkdir(path.join(root, 'bin'), { recursive: true });
  await writeFile(path.join(root, 'pyvenv.cfg'), `home = ${path.join(prefix, 'bin')}\n`);
  await symlink(interpreter, path.join(root, 'bin', 'python'));
}

describe('downloadable engines in the main process', () => {
  let root: string;
  let lab: string;
  let userData: string;
  let base: string;
  let mode: Mode;
  let release: (() => void) | undefined;
  let seen: Seen[];
  let server: ReturnType<typeof createServer>;
  const ipcs: { dispose(): Promise<void> }[] = [];

  function serve(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? '';
    const range = req.headers.range;
    seen.push({ url, range, authorization: req.headers.authorization });
    if (mode === 'refuse') {
      res.writeHead(403).end();
      return;
    }
    const file = url.replace(`/test/repo/resolve/${REVISION}/`, '');
    const body = content[file];
    if (!url.startsWith('/test/repo/resolve/') || !body) {
      res.writeHead(404).end();
      return;
    }
    let bytes = file === 'onnx/model.bin' && mode === 'corrupt' ? Buffer.alloc(body.length, 9) : body;
    const start = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
    bytes = bytes.subarray(start);
    const headers: Record<string, string | number> = { 'Content-Length': bytes.length };
    if (range) headers['Content-Range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    res.writeHead(range ? 206 : 200, headers);
    if (mode === 'stall' && file === 'onnx/model.bin') {
      res.write(bytes.subarray(0, 65_536));
      // The rest waits until the test lets it go, so a cancel always lands mid-download.
      release = () => res.end(bytes.subarray(65_536));
      return;
    }
    res.end(bytes);
  }

  beforeEach(async (ctx) => {
    root = await mkdtemp(path.join(os.tmpdir(), 'tessera-test-downloadable-'));
    ctx.onTestFinished(() => rm(root, { recursive: true, force: true }));
    mode = 'normal';
    release = undefined;
    seen = [];
    server = createServer(serve);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address');
    base = `http://127.0.0.1:${address.port}`;

    // A manifest lab with no models folder: the runtime must resolve without its own models.
    lab = path.join(root, 'light lab');
    await mkdir(path.join(lab, 'helper'), { recursive: true });
    await copyFile(fakeHelper, path.join(lab, 'helper', 'fake_helper.mjs'));
    await writeFile(path.join(lab, 'helper', 'serve.py'), '');
    await addEnvironment(lab, 'light');
    const engine = manifestEngine({
      id: 'light-kitten-nano', name: 'Light Kitten Nano', models: ['kitten-tts-nano-0.8-int8'], measured: undefined,
      voices: [{ id: 'low', name: 'Low', lang: 'en-US' }], launch: { env: 'light', script: 'helper/serve.py', args: ['--engine', ID] },
    });
    await writeFile(path.join(lab, 'engines.json'), JSON.stringify({ schema: 1, engines: [engine] }));
    // The real folder sits under "Application Support", so the path holds a space here too.
    userData = path.join(root, 'Application Support', 'user-data');
  });

  afterEach(async () => {
    release?.();
    await Promise.all(ipcs.splice(0).map((ipc) => ipc.dispose()));
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  });

  const engines = (gated?: string): Record<string, DownloadableEngine> => ({
    [ID]: {
      arch: ['arm64'],
      runsWith: ['light-kitten-nano'],
      gated,
      folders: [{
        dir: 'kitten-x', repo: 'test/repo', revision: REVISION, baseUrl: base,
        files: Object.entries(content).map(([name, body]) => [name, body.length, sha(body)]),
      }],
    },
  });

  function setup(opts: { arch?: string; gated?: string; hosts?: Record<string, HostFactory> } = {}) {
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
      voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => lab, testRuntime },
      log: (line) => logs.push(line),
      hosts: opts.hosts,
      downloadable: { engines: engines(opts.gated), allowHttpLoopback: true, arch: opts.arch ?? 'arm64' },
    });
    ipcs.push(ipc);
    const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!({ sender } as IpcMainInvokeEvent, ...args);
    const modelDir = path.join(userData, 'read-aloud', 'models', ID);
    const waitForEvent = (rid: string, payload: unknown) => vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('tessera:read-aloud-event', rid, payload);
    }, { timeout: 3000, interval: 10 });
    const status = async () => ((await call('downloadable')) as DownloadableStatus[]);
    return { ipc, call, send, logs, modelDir, waitForEvent, status };
  }

  const chosen = async (opts?: { arch?: string }) => {
    const s = setup(opts);
    await s.call('voice-lab-choose');
    return s;
  };

  const offers = async (call: (name: string, ...args: unknown[]) => Promise<unknown>) => (await call('engines')) as string[];

  it('lists nothing and refuses a download when no lab folder is chosen', async () => {
    const { call, status } = setup();
    expect(await status()).toEqual([]);
    expect(await offers(call)).toEqual([]);
    await expect(call('download', ID)).rejects.toThrow(NO_RUNTIME);
    expect(seen).toEqual([]);
  });

  it('reports a chosen lab as able to run the engine, with sources and size, before anything is downloaded', async () => {
    const { call, status } = await chosen();
    expect(await status()).toEqual([{
      engineId: ID, supported: true, runtime: true, reason: undefined, partialBytes: 0, downloading: false, complete: false, totalBytes, presentBytes: 0,
      sources: [{ name: 'test/repo', url: `https://huggingface.co/test/repo/tree/${REVISION}`, revision: REVISION, files: 2, bytes: totalBytes }],
    }]);
    expect(await offers(call)).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('downloads the files into the engine folder, reports progress and then offers the engine', async () => {
    const { call, send, status, modelDir } = await chosen();
    await call('download', ID);
    expect((await readdir(path.join(modelDir, 'kitten-x', 'onnx'))).sort()).toEqual(['model.bin']);
    expect((await readdir(path.join(modelDir, 'kitten-x'))).sort()).toEqual(['config.json', 'onnx']);
    const progress = send.mock.calls.filter(([channel]) => channel === 'tessera:read-aloud-progress').map(([, p]) => p);
    expect(progress.at(-1)).toEqual({
      engineId: ID, file: 'kitten-x/onnx/model.bin', received: content['onnx/model.bin'].length,
      total: content['onnx/model.bin'].length, overallReceived: totalBytes, overallTotal: totalBytes,
    });
    expect(await status()).toEqual([expect.objectContaining({ complete: true, presentBytes: totalBytes, runtime: true })]);
    expect(await offers(call)).toEqual([ID]);
    expect(seen.map((s) => s.url)).toEqual(Object.keys(content).map((f) => `/test/repo/resolve/${REVISION}/${f}`));
  });

  it.skipIf(process.platform !== 'darwin')('loads the downloaded folder into the lab helper, synthesizes and stops the helper on dispose', async () => {
    const { ipc, call, logs, modelDir, waitForEvent } = await chosen();
    await call('download', ID);
    expect(await call('load', ID, 'low')).toEqual({ sampleRate: 16000, voices: expect.arrayContaining([expect.objectContaining({ id: 'low' })]) });
    const args = logs.flatMap((l) => (l.startsWith('args:') ? [JSON.parse(l.slice('args:'.length)) as { modelDir: string; id: string }] : []));
    expect(args).toEqual([{ modelDir: await realpath(path.join(modelDir, 'kitten-x')), id: ID }]);

    await call('synthesize', 'r1', ID, 'one two three', 'low');
    await waitForEvent('r1', { type: 'done' });
    await call('synthesize', 'r2', ID, `read-file:${path.join(modelDir, 'kitten-x', 'config.json')}`, 'low');
    await waitForEvent('r2', { type: 'done' });
    expect(logs).toContain('read:ok');

    const pid = Number(logs.find((l) => l.startsWith('pid:'))!.slice('pid:'.length));
    expect(() => process.kill(pid, 0)).not.toThrow();
    await ipc.dispose();
    expectProcessGone(pid);
  }, 15_000);

  it('leaves a file that fails its checksum uninstalled and does not offer the engine', async () => {
    mode = 'corrupt';
    const { call, status, modelDir } = await chosen();
    await expect(call('download', ID)).rejects.toThrow('checksum mismatch for kitten-x/onnx/model.bin');
    expect(await readdir(path.join(modelDir, 'kitten-x', 'onnx'))).toEqual([]);
    expect(await status()).toEqual([expect.objectContaining({ complete: false, presentBytes: content['config.json'].length })]);
    expect(await offers(call)).toEqual([]);
  });

  it('keeps a partial file when a download is cancelled and resumes it with a Range request', async () => {
    mode = 'stall';
    const { call, send, modelDir, status } = await chosen();
    const settled = call('download', ID).catch((err: Error) => err);
    await vi.waitFor(() => {
      const partial = send.mock.calls.some(([channel, p]) => channel === 'tessera:read-aloud-progress' && p.file === 'kitten-x/onnx/model.bin' && p.received > 0 && p.received < p.total);
      expect(partial).toBe(true);
    }, { timeout: 3000, interval: 10 });
    await call('cancel-download', ID);
    expect(await settled).toMatchObject({ name: 'AbortError' });
    const have = (await stat(path.join(modelDir, 'kitten-x', 'onnx', 'model.bin.part'))).size;
    expect(have).toBeGreaterThan(0);
    expect(have).toBeLessThan(content['onnx/model.bin'].length);

    mode = 'normal';
    const before = seen.length;
    await call('download', ID);
    expect(seen.slice(before).map((s) => s.range)).toEqual([`bytes=${have}-`]);
    expect(await status()).toEqual([expect.objectContaining({ complete: true })]);
  });

  it('removes the files and takes the engine off the offer', async () => {
    const { call, modelDir, status } = await chosen();
    await call('download', ID);
    expect(await offers(call)).toEqual([ID]);
    await call('remove-files', ID);
    await expect(readdir(modelDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await offers(call)).toEqual([]);
    expect(await status()).toEqual([expect.objectContaining({ complete: false, presentBytes: 0 })]);
  });

  it.skipIf(process.platform !== 'darwin')('stops the loaded engine when its files are removed', async () => {
    const { call, logs, modelDir } = await chosen();
    await call('download', ID);
    await call('load', ID, 'low');
    const pid = Number(logs.find((l) => l.startsWith('pid:'))!.slice('pid:'.length));
    expect(() => process.kill(pid, 0)).not.toThrow();
    await call('remove-files', ID);
    expectProcessGone(pid);
    await expect(readdir(modelDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(call('synthesize', 'r1', ID, 'one', 'low')).rejects.toThrow('The engine is not loaded');
    expect(await offers(call)).toEqual([]);
  }, 15_000);

  it('refuses the engine on a processor type it does not list', async () => {
    const { call, status } = await chosen({ arch: 'x64' });
    expect(await status()).toEqual([expect.objectContaining({ engineId: ID, supported: false, runtime: false, reason: NOT_FOR_THIS_MAC })]);
    await expect(call('download', ID)).rejects.toThrow(NOT_FOR_THIS_MAC);
    await expect(call('load', ID, 'low')).rejects.toThrow(NOT_FOR_THIS_MAC);
    expect(await offers(call)).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('stops offering the engine when the lab folder is forgotten, and still lists it so the files can be removed', async () => {
    const { call, status, modelDir } = await chosen();
    await call('download', ID);
    expect(await offers(call)).toEqual([ID]);
    await call('voice-lab-clear', lab);
    expect(await offers(call)).toEqual([]);
    expect(await status()).toEqual([expect.objectContaining({ engineId: ID, complete: true, runtime: false, reason: NO_RUNTIME, presentBytes: totalBytes })]);
    await call('remove-files', ID);
    await expect(readdir(modelDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await status()).toEqual([]);
  });
  it('reports a stopped download, keeps it listed without a lab folder and removes it', async () => {
    mode = 'stall';
    const { call, send, modelDir, status } = await chosen();
    const settled = call('download', ID).catch((err: Error) => err);
    await vi.waitFor(() => {
      expect(send.mock.calls.some(([channel, p]) => channel === 'tessera:read-aloud-progress' && p.file === 'kitten-x/onnx/model.bin' && p.received > 0)).toBe(true);
    }, { timeout: 3000, interval: 10 });
    expect(await status()).toEqual([expect.objectContaining({ downloading: true })]);
    // A second request joins the running download and must not take its cancel away.
    const joined = call('download', ID, true).catch((err: Error) => err);
    await call('cancel-download', ID);
    expect(await settled).toMatchObject({ name: 'AbortError' });
    expect(await joined).toMatchObject({ name: 'AbortError' });
    const [after] = await status();
    expect(after.downloading).toBe(false);
    // With nothing running, a join starts nothing.
    const before = seen.length;
    await call('download', ID, true);
    expect(seen.length).toBe(before);
    expect(after.partialBytes).toBeGreaterThan(0);
    await call('voice-lab-clear', lab);
    expect(await status()).toEqual([expect.objectContaining({ engineId: ID, complete: false, reason: NO_RUNTIME })]);
    await call('remove-files', ID);
    await expect(readdir(modelDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await status()).toEqual([]);
  });

  it('cancels a running download when the files are removed', async () => {
    mode = 'stall';
    const { call, send, modelDir } = await chosen();
    const settled = call('download', ID).catch((err: Error) => err);
    await vi.waitFor(() => {
      expect(send.mock.calls.some(([channel, p]) => channel === 'tessera:read-aloud-progress' && p.file === 'kitten-x/onnx/model.bin' && p.received > 0)).toBe(true);
    }, { timeout: 3000, interval: 10 });
    await call('remove-files', ID);
    expect(await settled).toMatchObject({ name: 'AbortError' });
    await expect(readdir(modelDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps listing engines when a model folder cannot be read, and lets it be removed', async () => {
    const { call, status, modelDir } = await chosen();
    await mkdir(path.dirname(modelDir), { recursive: true });
    await symlink(os.tmpdir(), modelDir);
    expect(await offers(call)).toEqual([]);
    expect(await status()).toEqual([expect.objectContaining({ engineId: ID, complete: false, reason: 'The model folder cannot be read. Remove it and download again.' })]);
    await expect(call('download', ID)).rejects.toThrow('cannot be read');
    await call('remove-files', ID);
    expect(await status()).toEqual([expect.objectContaining({ complete: false, reason: undefined })]);
  });

  describe('a gated engine', () => {
    const TERMS = 'https://huggingface.co/test/repo';
    const HELP = `Kitten TTS Nano 0.8 is a gated model. Accept its terms at ${TERMS}, run "hf auth login" in a terminal, then download again.`;
    const login = (token: string) => {
      vi.stubEnv('HF_TOKEN', token);
      vi.stubEnv('HF_TOKEN_PATH', path.join(root, 'no-token'));
    };
    afterEach(() => vi.unstubAllEnvs());

    it('sends the saved login with each file and says so in its status', async () => {
      login('hf_synthetic0001');
      const { call, status } = setup({ gated: TERMS });
      await call('voice-lab-choose');
      await call('download', ID);
      expect(seen.map((s) => s.authorization)).toEqual(['Bearer hf_synthetic0001', 'Bearer hf_synthetic0001']);
      expect(await status()).toEqual([expect.objectContaining({ complete: true, gated: TERMS })]);
    });

    it('asks for no file without a login and explains what to do', async () => {
      login('');
      const { call } = setup({ gated: TERMS });
      await call('voice-lab-choose');
      await expect(call('download', ID)).rejects.toThrow(HELP);
      expect(seen).toEqual([]);
    });

    it('explains a refusal by Hugging Face, and leaves the refusal of an open engine as it is', async () => {
      login('hf_synthetic0001');
      mode = 'refuse';
      const gated = setup({ gated: TERMS });
      await gated.call('voice-lab-choose');
      await expect(gated.call('download', ID)).rejects.toThrow(HELP);
      const open = await chosen();
      await expect(open.call('download', ID)).rejects.toThrow('HTTP 403 downloading kitten-x/config.json');
      expect(seen.at(-1)!.authorization).toBeUndefined();
    });
  });

  it.skipIf(process.platform !== 'darwin')('runs a downloadable engine in a helper of its own once its files are installed, and cleans up after it', async () => {
    const dispose = vi.fn();
    const made: string[] = [];
    const hosts: Record<string, HostFactory> = {
      [ID]: async (modelDir) => {
        made.push(modelDir);
        return { host: new HelperHost({ engineId: ID, command: process.execPath, args: [fakeHelper, ID] }), dispose };
      },
    };
    const { ipc, call, status, modelDir } = setup({ hosts });
    expect(await status()).toEqual([expect.objectContaining({ runtime: true, complete: false })]);
    expect(await offers(call)).toEqual([]);
    await expect(call('load', ID, 'low')).rejects.toThrow('The model files are not downloaded');
    await call('download', ID);
    expect(await offers(call)).toEqual([ID]);
    await call('load', ID, 'low');
    expect(made).toEqual([modelDir]);
    await ipc.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);

    const intel = setup({ hosts, arch: 'x64' });
    await expect(intel.call('load', ID, 'low')).rejects.toThrow(NOT_FOR_THIS_MAC);
  }, 15_000);
});
