import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SynthHandle } from '../../electron/readAloud/host';
import { registerReadAloudIpc } from '../../electron/readAloud/ipc';
import { createVoiceLabHost, inspectVoiceLab, voiceLabProfile } from '../../electron/readAloud/voiceLab';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fakeHelper = path.join(repo, 'tests/fixtures/readAloud/fake_helper.mjs');
const voiceIds = ['low', 'high'];
const ready = { sampleRate: 16000, voices: voiceIds.map((id) => expect.objectContaining({ id })) };

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function addEnvironment(lab: string, name: string) {
  const root = path.join(lab, 'env', name);
  await mkdir(path.join(root, 'bin'), { recursive: true });
  await writeFile(path.join(root, 'pyvenv.cfg'), `home = ${path.dirname(process.execPath)}\n`);
  const command = `exec ${shellQuote(process.execPath)} ${shellQuote(path.join(lab, 'fake_helper.mjs'))} "$8"`;
  await writeFile(path.join(root, 'bin', 'python'), `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\n${command}\n`, { mode: 0o755 });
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
      copyFile(fakeHelper, path.join(lab, 'fake_helper.mjs')),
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

  it.skipIf(process.platform !== 'darwin')('loads and synthesizes under the macOS sandbox with restricted file and network access', async () => {
    const labFile = path.join(lab, 'read-probe.txt');
    const blockedWrite = path.join(lab, 'write-probe.txt');
    await writeFile(labFile, 'fixture');
    const logs: string[] = [];
    const { host, modelDir, dispose } = await createVoiceLabHost(lab, 'lab-phonon', {
      helperDir: path.join(lab, 'helper'), log: (line) => logs.push(line), startTimeoutMs: 3000,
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
      await probe(`read-file:${labFile}`, /^read:ok$/);
      const relative = path.relative(os.homedir(), repo);
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        const results = path.join(repo, 'test-results');
        await mkdir(results, { recursive: true });
        const fixtureDir = await mkdtemp(path.join(results, 'voice-lab-read-probe-'));
        try {
          const homeFile = path.join(fixtureDir, 'fixture.txt');
          await writeFile(homeFile, 'fixture');
          await probe(`read-file:${homeFile}`, /^read:denied E(?:ACCES|PERM)$/);
        } finally {
          await rm(fixtureDir, { recursive: true, force: true });
        }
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
      voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => lab },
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
      expect(await call('voice-lab-choose')).toMatchObject({ valid: true, folder: lab });
      const stored = await readFile(path.join(userData, 'read-aloud', 'voice-lab.json'), 'utf8');
      expect(JSON.parse(stored)).toEqual({ folder: lab });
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
        voiceLab: { helperDir: path.join(lab, 'helper'), chooseFolder: async () => lab },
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

it('restricts the sandbox profile to the declared read roots and temp writes', () => {
  const roots = ['/voice lab', '/python', '/helper'];
  const profile = voiceLabProfile({ readRoots: roots, tmp: '/tmp/voice', home: '/Users/fixture' });
  expect(profile).toContain('(deny network*)');
  expect(profile).toContain('(deny file-write*)');
  expect(profile).toContain('(allow file-write* (subpath "/tmp/voice") (literal "/dev/null"))');
  expect(profile).toContain('(deny file-read-data (subpath "/Users/fixture") (subpath "/Volumes"))');
  expect(profile).toContain('(allow file-read-data (subpath "/voice lab") (subpath "/python") (subpath "/helper") (subpath "/tmp/voice"))');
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
