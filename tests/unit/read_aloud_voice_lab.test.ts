import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SynthHandle } from '../../electron/readAloud/host';
import { registerReadAloudIpc } from '../../electron/readAloud/ipc';
import { createLabHost, createVoiceLabHost, inspectVoiceLab, inspectVoiceLabs } from '../../electron/readAloud/voiceLab';
import { manifestEngine } from '../fixtures/readAloud/labManifest';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fakeHelper = path.join(repo, 'tests/fixtures/readAloud/fake_helper.mjs');
const voiceIds = ['low', 'high'];
const ready = { sampleRate: 16000, voices: voiceIds.map((id) => expect.objectContaining({ id })) };

/** Node, which runs the fake helper; the sandbox admits it through the test runtime seam. */
const testRuntime = process.execPath;

/**
 * A lab environment laid out as uv makes one: `bin/python` links to an interpreter in a CPython
 * prefix with its standard library landmark. The interpreter is a Node script that runs the fake helper.
 */
async function addEnvironment(lab: string, name: string) {
  const prefix = path.join(path.dirname(lab), `cpython-${name}`);
  await mkdir(path.join(prefix, 'bin'), { recursive: true });
  await mkdir(path.join(prefix, 'lib', 'python3.13'), { recursive: true });
  await writeFile(path.join(prefix, 'lib', 'python3.13', 'os.py'), '');
  const interpreter = path.join(prefix, 'bin', 'python3.13');
  const helper = pathToFileURL(path.join(lab, 'helper', 'fake_helper.mjs')).href;
  // Arguments: -u script --engine NAME --model-dir DIR --id ENGINE_ID; the fake helper takes the id.
  await writeFile(interpreter, `#!${process.execPath}\nconst id = process.argv[process.argv.indexOf('--id') + 1];\nprocess.argv = [process.argv[0], process.argv[1], id];\nimport(${JSON.stringify(helper)});\n`, { mode: 0o755 });
  const root = path.join(lab, 'env', name);
  await mkdir(path.join(root, 'bin'), { recursive: true });
  await writeFile(path.join(root, 'pyvenv.cfg'), `home = ${path.join(prefix, 'bin')}\n`);
  await symlink(interpreter, path.join(root, 'bin', 'python'));
}

async function addModel(lab: string, name: string, sizes: number[]) {
  const models = path.join(lab, 'models');
  const folder = path.join(models, name);
  await mkdir(folder, { recursive: true });
  const manifest = sizes.map((size, i) => ({ file: `model-${i}.bin`, size }));
  await Promise.all(manifest.map(({ file, size }) => writeFile(path.join(folder, file), Buffer.alloc(size))));
  await writeFile(path.join(models, `${name}.manifest.json`), JSON.stringify(manifest));
}

async function countSamples(handle: SynthHandle) {
  let count = 0;
  for await (const event of handle.events) {
    if (event.type === 'audio') count += event.samples.length;
  }
  return count;
}

function expectProcessGone(pid: number) {
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
}

describe('voice lab', () => {
  let lab: string;

  beforeEach(async (ctx) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tessera-test-voice-lab-'));
    ctx.onTestFinished(() => rm(root, { recursive: true, force: true }));
    lab = path.join(root, 'voice lab');
    await mkdir(path.join(lab, 'helper'), { recursive: true });
    await Promise.all([
      copyFile(fakeHelper, path.join(lab, 'helper', 'fake_helper.mjs')),
      writeFile(path.join(lab, 'helper', 'tts_helper.py'), ''),
      addEnvironment(lab, 'notorch'),
      addModel(lab, 'phonon-31m-en', [8, 13]),
      addModel(lab, 'phonon-voices', [17]),
      addModel(lab, 'kokoro-82m-bf16', [29]),
    ]);
  });

  it('counts model bytes and reports a missing per-engine environment', async () => {
    const status = await inspectVoiceLab(lab);
    expect(status).toMatchObject({ folder: lab, valid: true, problems: [] });
    expect(status.engines['lab-phonon']).toEqual({ available: true, bytes: 38 });
    expect(status.engines['lab-kokoro']).toEqual({
      available: false, bytes: 0, problem: expect.stringContaining('Python environment env/mlx is missing or broken'),
    });
    await addEnvironment(lab, 'mlx');
    expect((await inspectVoiceLab(lab)).engines['lab-kokoro']).toEqual({ available: true, bytes: 29 });
  });

  it('names a missing model folder', async () => {
    await rm(path.join(lab, 'models', 'phonon-voices'), { recursive: true });
    const status = await inspectVoiceLab(lab);
    expect(status.valid).toBe(true);
    expect(status.engines['lab-phonon']).toEqual({
      available: false, bytes: 21, problem: 'Model folder missing: models/phonon-voices',
    });
  });

  it('rejects files with the wrong size', async () => {
    await writeFile(path.join(lab, 'models', 'phonon-31m-en', 'model-0.bin'), Buffer.alloc(7));
    const status = await inspectVoiceLab(lab);
    expect(status.valid).toBe(true);
    expect(status.engines['lab-phonon']).toEqual({
      available: false, bytes: 0, problem: 'models/phonon-31m-en: model-0.bin has the wrong size',
    });
  });

  it('rejects a lab with no base Python configuration', async () => {
    await rm(path.join(lab, 'env', 'notorch', 'pyvenv.cfg'));
    const status = await inspectVoiceLab(lab);
    expect(status.valid).toBe(false);
    expect(status.problems).toEqual([expect.stringMatching(/Python environment env\/notorch.*pyvenv\.cfg/)]);
    expect(status.engines['lab-phonon'].available).toBe(false);
  });

  it('rejects a folder that lacks the lab layout', async () => {
    const folder = path.join(lab, 'helper');
    const status = await inspectVoiceLab(folder);
    expect(status).toMatchObject({ folder, valid: false });
    expect(status.problems).toEqual(expect.arrayContaining([
      expect.stringContaining('helper/tts_helper.py is missing'),
      'The models folder is missing.',
    ]));
  });

  it.skipIf(process.platform !== 'darwin')('loads and synthesizes under the macOS sandbox, reading only its own model folders', async () => {
    const labFile = path.join(lab, 'read-probe.txt');
    const blockedWrite = path.join(lab, 'write-probe.txt');
    await writeFile(labFile, 'fixture');
    const logs: string[] = [];
    const { host, modelDir, dispose } = await createVoiceLabHost(lab, 'lab-phonon', {
      helperDir: path.join(lab, 'helper'), log: (line) => logs.push(line), startTimeoutMs: 3000, testRuntime,
    });
    try {
      await expect(host.start()).resolves.toEqual(ready);
      await expect(host.load(modelDir, 'low')).resolves.toBeUndefined();
      expect(await countSamples(host.synthesize('speech', 'one two three', 'low'))).toBe(2400);
      async function probe(text: string, result: RegExp) {
        const before = logs.length;
        expect(await countSamples(host.synthesize('probe', text, 'low'))).toBe(0);
        expect(logs.slice(before)).toEqual([expect.stringMatching(result)]);
      }
      await probe('probe-network', /^network:denied \S+$/);
      // The engine's model folder and its extra folder are readable; the rest of the lab is not.
      await probe(`read-file:${path.join(lab, 'models', 'phonon-31m-en', 'model-0.bin')}`, /^read:ok$/);
      await probe(`read-file:${path.join(lab, 'models', 'phonon-voices', 'model-0.bin')}`, /^read:ok$/);
      await probe(`read-file:${path.join(lab, 'models', 'kokoro-82m-bf16', 'model-0.bin')}`, /^read:denied E(?:ACCES|PERM)$/);
      await probe(`read-file:${path.join(lab, 'models', 'phonon-31m-en.manifest.json')}`, /^read:denied E(?:ACCES|PERM)$/);
      await probe(`read-file:${labFile}`, /^read:denied E(?:ACCES|PERM)$/);
      // Any folder outside the lab, the interpreter and the helper code is unreadable, the home folder included.
      const outside = await mkdtemp(path.join(os.tmpdir(), 'tessera-voice-lab-outside-'));
      try {
        const file = path.join(outside, 'fixture.txt');
        await writeFile(file, 'fixture');
        await probe(`read-file:${file}`, /^read:denied E(?:ACCES|PERM)$/);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
      await probe(`write-file:${blockedWrite}`, /^write:denied E(?:ACCES|PERM)$/);
      await expect(readFile(blockedWrite)).rejects.toMatchObject({ code: 'ENOENT' });
      await probe('write-file:$TMPDIR/x', /^write:ok$/);
      await probe('read-file:$TMPDIR/x', /^read:ok$/);
    } finally {
      await host.stop();
      dispose();
    }
  });

  it.skipIf(process.platform !== 'darwin')('persists the chosen lab and replaces helpers on switch, crash and dispose', async () => {
    await addEnvironment(lab, 'mlx');
    const invoke = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const send = vi.fn();
    const sender = { id: 1, isDestroyed: () => false, send, once: vi.fn() } as unknown as WebContents;
    const event = { sender } as IpcMainInvokeEvent;
    const userData = path.join(path.dirname(lab), 'user-data');
    const logs: string[] = [];
    const ipc = registerReadAloudIpc({
      handle<A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
        invoke.set(channel, (event, ...args) => fn(event, ...(args as A)));
      },
      on: vi.fn(),
      userData,
      voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => lab, testRuntime },
      log: (line) => logs.push(line),
    });
    const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!(event, ...args);
    const waitForEvent = (id: string, payload: unknown) => vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('tessera:read-aloud-event', id, payload);
    }, { timeout: 2000, interval: 10 });
    async function helperPid(engine: string, request: string) {
      const before = logs.length;
      await call('synthesize', request, engine, 'probe-pid', 'low');
      await waitForEvent(request, { type: 'done' });
      expect(logs.slice(before)).toEqual([expect.stringMatching(/^pid:[1-9]\d*$/)]);
      const pid = Number(logs[before].slice('pid:'.length));
      expect(() => process.kill(pid, 0)).not.toThrow();
      return pid;
    }

    let restarted: number;
    try {
      expect(await call('engines')).toEqual([]);
      expect(await call('load', 'lab-phonon', 'low')).toEqual({ failed: 'no-lab', message: 'Choose the voice lab folder in settings.' });
      expect(await call('voice-lab-choose')).toMatchObject({ folders: [lab], labs: [{ folder: lab, valid: true, manifest: false }] });
      const stored = await readFile(path.join(userData, 'read-aloud', 'voice-lab.json'), 'utf8');
      expect(JSON.parse(stored)).toEqual({ folders: [lab] });
      expect(await call('engines')).toEqual(['lab-phonon', 'lab-kokoro']);

      expect(await call('load', 'lab-phonon', 'low')).toEqual(ready);
      const first = await helperPid('lab-phonon', 'first-pid');
      expect(await call('load', 'lab-kokoro', 'low')).toEqual(ready);
      expectProcessGone(first);
      const second = await helperPid('lab-kokoro', 'second-pid');

      await call('synthesize', 'crashed', 'lab-kokoro', 'crash', 'low');
      await waitForEvent('crashed', { type: 'error', message: 'Voice engine stopped; restarting' });
      const restartStart = performance.now();
      expect(await call('load', 'lab-kokoro', 'low')).toEqual(ready);
      expect(performance.now() - restartStart).toBeGreaterThanOrEqual(490);
      expectProcessGone(second);
      restarted = await helperPid('lab-kokoro', 'restarted-pid');
      expect(restarted).not.toBe(second);
    } finally {
      await ipc.dispose();
    }
    expectProcessGone(restarted);
  }, 10_000);

  /** Main-process IPC over a fake window, with the chosen folders queued for the picker. */
  function labIpc(picks: string[]) {
    const invoke = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: vi.fn() }) as unknown as WebContents & EventEmitter;
    const userData = path.join(path.dirname(lab), 'user-data');
    const logs: string[] = [];
    const ipc = registerReadAloudIpc({
      handle<A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
        invoke.set(channel, (event, ...args) => fn(event, ...(args as A)));
      },
      on: vi.fn(),
      userData,
      voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => picks.shift() ?? null, testRuntime },
      log: (line) => logs.push(line),
    });
    const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!({ sender } as IpcMainInvokeEvent, ...args);
    return { ipc, call, userData, logs, sender };
  }

  /** A second lab that describes its engines in engines.json and runs them with its own helper. */
  async function manifestLab(engines: Record<string, unknown>[]) {
    const light = path.join(path.dirname(lab), 'light lab');
    await mkdir(path.join(light, 'helper', 'bin'), { recursive: true });
    await copyFile(fakeHelper, path.join(light, 'helper', 'fake_helper.mjs'));
    await writeFile(path.join(light, 'helper', 'serve.py'), '');
    // A native helper: a program started directly, here a Node script beside its own copy of the fake helper.
    await copyFile(fakeHelper, path.join(light, 'helper', 'bin', 'fake_helper.mjs'));
    // The real path: the sandbox matches resolved paths, and the temp folder sits behind a link.
    const native = pathToFileURL(await realpath(path.join(light, 'helper', 'bin', 'fake_helper.mjs'))).href;
    await writeFile(path.join(light, 'helper', 'bin', 'native-helper'), `#!${process.execPath}\nconst id = process.argv[process.argv.indexOf('--id') + 1];\nprocess.argv = [process.argv[0], process.argv[1], id];\nimport(${JSON.stringify(native)});\n`, { mode: 0o755 });
    // The env's interpreter runs helper/fake_helper.mjs whatever script it is given.
    await addEnvironment(light, 'light');
    await addModel(light, 'kitten-tts-mini-0.8', [11]);
    await addModel(light, 'supertonic-3', [5]);
    await writeFile(path.join(light, 'engines.json'), JSON.stringify({ schema: 1, engines }));
    return light;
  }

  const kitten = manifestEngine({ id: 'light-kitten-mini', models: ['kitten-tts-mini-0.8'], voices: [{ id: 'low', name: 'Low', lang: 'en-US' }] });
  const supertonic = manifestEngine({
    id: 'supertonic-3', name: 'Supertonic 3', runtime: 'ONNX Runtime', models: ['supertonic-3'],
    voices: [{ id: 'low', name: 'Low', lang: 'en-US' }], launch: { command: 'helper/bin/native-helper' }, measured: undefined,
  });

  it('reads the one-folder settings of earlier versions', async () => {
    const userData = path.join(path.dirname(lab), 'user-data');
    await mkdir(path.join(userData, 'read-aloud'), { recursive: true });
    await writeFile(path.join(userData, 'read-aloud', 'voice-lab.json'), JSON.stringify({ folder: lab }));
    const { ipc, call } = labIpc([]);
    try {
      expect(await call('voice-lab')).toMatchObject({ folders: [lab], labs: [{ folder: lab, valid: true }] });
      expect(await call('engines')).toEqual(['lab-phonon']);
    } finally {
      await ipc.dispose();
    }
  });

  it.skipIf(process.platform !== 'darwin')('adds a second lab whose engines.json engines run with its own helpers, Python or native', async () => {
    const light = await manifestLab([kitten, supertonic, manifestEngine({ id: 'lab-phonon', name: 'Shadow' })]);
    const { ipc, call, userData, logs } = labIpc([lab, light]);
    try {
      await call('voice-lab-choose');
      const status = (await call('voice-lab-choose')) as { folders: string[]; labs: { problems: string[]; manifest: boolean }[]; infos: { id: string }[]; engines: Record<string, { available: boolean; folder?: string }> };
      expect(status.folders).toEqual([lab, light]);
      expect(status.labs[1]).toMatchObject({ manifest: true, problems: [expect.stringMatching(/lab-phonon is already taken/)] });
      expect(status.infos.map((i) => i.id)).toEqual(['light-kitten-mini', 'supertonic-3']);
      expect(status.engines['light-kitten-mini']).toMatchObject({ available: true, folder: light });
      expect(status.engines['lab-phonon']).toMatchObject({ available: true, folder: lab });
      expect(JSON.parse(await readFile(path.join(userData, 'read-aloud', 'voice-lab.json'), 'utf8'))).toEqual({ folders: [lab, light] });
      const offers = (await call('engines')) as (string | { id: string; budget?: unknown })[];
      expect(offers).toEqual(['lab-phonon', expect.objectContaining({ id: 'light-kitten-mini', budget: expect.objectContaining({ loadedRealTimeFactor: 22 }) }), expect.objectContaining({ id: 'supertonic-3' })]);
      for (const id of ['light-kitten-mini', 'supertonic-3']) {
        expect(await call('load', id, 'low').catch((err) => `${err}\n${logs.join('\n')}`)).toEqual(ready);
      }
      // Forgetting the folder stops its engine and takes its engines away.
      const after = (await call('voice-lab-clear', light)) as { folders: string[] };
      expect(after.folders).toEqual([lab]);
      expect(await call('engines')).toEqual(['lab-phonon']);
      await expect(call('load', 'light-kitten-mini', 'low')).rejects.toThrow(/Unknown read aloud engine/);
    } finally {
      await ipc.dispose();
    }
  }, 15_000);

  it.skipIf(process.platform !== 'darwin')('lets a manifest helper read only its model folders and its own code', async () => {
    const light = await manifestLab([kitten]);
    await writeFile(path.join(light, 'notes.txt'), 'fixture');
    const logs: string[] = [];
    const { status, specs } = await inspectVoiceLabs([light], new Set(['system']));
    expect(status.engines['light-kitten-mini'].available).toBe(true);
    const { host, modelDir, dispose } = await createLabHost(specs.get('light-kitten-mini')!, { helperDir: path.join(lab, 'helper'), log: (l) => logs.push(l), testRuntime });
    try {
      await host.start();
      await host.load(modelDir, 'low');
      const probe = async (file: string) => {
        const before = logs.length;
        await countSamples(host.synthesize('probe', `read-file:${file}`, 'low'));
        return logs.slice(before).join();
      };
      expect(await probe(path.join(light, 'models', 'kitten-tts-mini-0.8', 'model-0.bin'))).toBe('read:ok');
      expect(await probe(path.join(light, 'models', 'supertonic-3', 'model-0.bin'))).toMatch(/^read:denied/);
      expect(await probe(path.join(light, 'notes.txt'))).toMatch(/^read:denied/);
      expect(await probe(path.join(lab, 'models', 'phonon-31m-en', 'model-0.bin'))).toMatch(/^read:denied/);
    } finally {
      await host.stop();
      dispose();
    }
  });

  it('refuses a manifest whose paths leave the lab folder through a link', async () => {
    const light = await manifestLab([kitten]);
    await rm(path.join(light, 'models', 'kitten-tts-mini-0.8'), { recursive: true });
    await symlink(path.join(lab, 'models', 'phonon-31m-en'), path.join(light, 'models', 'kitten-tts-mini-0.8'));
    const status = await inspectVoiceLab(light);
    expect(status.engines['light-kitten-mini']).toMatchObject({ available: false, problem: 'models/kitten-tts-mini-0.8 leads outside the lab folder' });
  });

  it.skipIf(process.platform !== 'darwin')('measures each engine idle and under a load it starts and stops, and keeps the figures', async () => {
    const { ipc, call, userData } = labIpc([lab]);
    try {
      await call('voice-lab-choose');
      const results = (await call('measure')) as { engineId: string; budget?: Record<string, unknown>; error?: string; measurement?: { loadAverage: unknown } }[];
      expect(results.map((r) => [r.engineId, r.error])).toEqual([['lab-phonon', undefined]]);
      expect(results[0].budget).toMatchObject({ realTimeFactor: expect.any(Number), loadedRealTimeFactor: expect.any(Number), memoryMb: expect.any(Number), firstAudioMs: expect.any(Number), measuredOn: expect.stringMatching(/CPU threads/) });
      const kept = JSON.parse(await readFile(path.join(userData, 'read-aloud', 'measured.json'), 'utf8'));
      expect(kept['lab-phonon']).toEqual(results[0].budget);
      expect(((await call('voice-lab')) as { measured: Record<string, unknown> }).measured['lab-phonon']).toEqual(results[0].budget);
    } finally {
      await ipc.dispose();
    }
  }, 60_000);

  describe('recognition checks', () => {
    async function checkerIpc() {
      await addEnvironment(lab, 'mlx');
      await addModel(lab, 'whisper-medium.en-mlx', [5]);
      const invoke = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
      const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: vi.fn() }) as unknown as WebContents & EventEmitter;
      const logs: string[] = [];
      const ipc = registerReadAloudIpc({
        handle<A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
          invoke.set(channel, (event, ...args) => fn(event, ...(args as A)));
        },
        on: vi.fn(),
        userData: path.join(path.dirname(lab), 'user-data'),
        voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => lab, testRuntime },
        log: (line) => logs.push(line),
      });
      const call = async (name: string, ...args: unknown[]) => invoke.get(`read-aloud:${name}`)!({ sender } as IpcMainInvokeEvent, ...args);
      await call('voice-lab-choose');
      const pids = () => logs.flatMap((l) => /^pid:(\d+)$/.exec(l)?.[1] ?? []).map(Number);
      const tempDirs = async () => (await readdir(os.tmpdir())).filter((n) => n.startsWith('tessera-voice-')).sort();
      return { ipc, call, sender, pids, tempDirs };
    }
    const samples = () => new Float32Array(1600).fill(0.25);

    it.skipIf(process.platform !== 'darwin')('starts one recognition helper for concurrent checks and leaves no temp folder', async () => {
      const { ipc, call, pids, tempDirs } = await checkerIpc();
      const before = await tempDirs();
      try {
        const [a, b] = await Promise.all([call('check', 'c1', samples(), 16000), call('check', 'c2', samples(), 16000)]);
        expect(a).toMatchObject({ text: expect.stringContaining('1600 samples') });
        expect(b).toMatchObject({ text: expect.stringContaining('1600 samples') });
        expect(pids()).toHaveLength(1);
      } finally {
        await ipc.dispose();
      }
      for (const pid of pids()) expectProcessGone(pid);
      expect(await tempDirs()).toEqual(before);
    });

    it.skipIf(process.platform !== 'darwin')('starts a new recognition helper after the last one died', async () => {
      const { ipc, call, pids } = await checkerIpc();
      try {
        await call('check', 'c1', samples(), 16000);
        const [first] = pids();
        process.kill(first, 'SIGKILL');
        await vi.waitFor(() => expectProcessGone(first));
        await new Promise((r) => setTimeout(r, 50));
        await expect(call('check', 'c2', samples(), 16000)).resolves.toMatchObject({ text: expect.stringContaining('1600 samples') });
        expect(pids()).toHaveLength(2);
      } finally {
        await ipc.dispose();
      }
    });

    it.skipIf(process.platform !== 'darwin')('stops the recognition helper when its window closes', async () => {
      const { ipc, call, sender, pids, tempDirs } = await checkerIpc();
      const before = await tempDirs();
      try {
        await call('check', 'c1', samples(), 16000);
        const [pid] = pids();
        sender.emit('destroyed');
        await vi.waitFor(() => expectProcessGone(pid), { timeout: 3000 });
        await vi.waitFor(async () => expect(await tempDirs()).toEqual(before));
      } finally {
        await ipc.dispose();
      }
    });
  });
});

it('the helper exits when its killed parent closes stdin', async () => {
  const script = `
    import { spawn } from 'node:child_process';
    const helper = spawn(process.execPath, [process.argv[1]], { stdio: ['pipe', 'pipe', 'inherit'] });
    helper.stdout.once('data', () => console.log(helper.pid));
  `;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', script, fakeHelper], {
    stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const exit = once(parent, 'exit');
  const lines = createInterface({ input: parent.stdout });
  let helperPid: number | undefined;
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(2000) });
    expect(line).toMatch(/^[1-9]\d*$/);
    helperPid = Number(line);
    expect(() => process.kill(helperPid!, 0)).not.toThrow();
    expect(parent.kill('SIGKILL')).toBe(true);
    await expect(exit).resolves.toEqual([null, 'SIGKILL']);
    await vi.waitFor(() => expectProcessGone(helperPid!), { timeout: 2000, interval: 20 });
    helperPid = undefined;
  } finally {
    lines.close();
    if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
    await exit;
    if (helperPid !== undefined) {
      try {
        process.kill(helperPid, 'SIGKILL');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
      }
    }
  }
});
