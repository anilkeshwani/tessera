import path from 'node:path';
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import { catalogEntry } from '../../src/features/readAloud/engines/catalog';
import type { SynthEvent } from '../../src/features/readAloud/engines/types';
import { ModelDownloads } from './downloads';
import { HelperHost } from './helperHost';
import type { ReadAloudHost, SynthHandle } from './host';
import { createVoiceLabHost, inspectVoiceLab, VOICE_LAB_CHECKER_ID, VOICE_LAB_ENGINES, VoiceLabStore, type VoiceLabStatus } from './voiceLab';

/**
 * Read aloud in the main process: model downloads and engines that run here or in a helper process.
 * The renderer names an engine by id; URLs, file names and commands come only from this side.
 */

/** Starts the host of a main or helper engine. A later adapter adds its engine here. */
export type HostFactory = (modelDir: string) => ReadAloudHost;

/**
 * The fake helper used by automated tests, enabled only when an unpackaged build gets the script
 * path through the environment. It runs with Electron's own Node, so it needs nothing installed.
 */
export const TEST_HELPER_ENV = 'TESSERA_READ_ALOUD_TEST_HELPER';

export interface ReadAloudIpcDeps {
  handle<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>): void;
  on(channel: string, fn: (e: IpcMainEvent, ...args: unknown[]) => void): void;
  userData: string;
  /** Extra hosts by engine id, for tests and later adapters. */
  hosts?: Record<string, HostFactory>;
  log?: (line: string) => void;
  /** The voice lab trial (desktop only): where the helper code lives and how to ask for a folder. */
  voiceLab?: {
    helperDir: string;
    chooseFolder(sender: WebContents): Promise<string | null>;
    /** Vault folders, which a helper must never read. */
    vaults?: () => string[];
    /** Tests only: see `voiceLabTestRuntime`. */
    testRuntime?: string;
  };
}

/** Shown in the player when a helper dies; the next request starts it again. */
export const ENGINE_STOPPED = 'Voice engine stopped; restarting';
const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES = 4;

export function testHelperHosts(env: NodeJS.ProcessEnv, packaged: boolean, execPath: string, log?: (line: string) => void): Record<string, HostFactory> {
  const script = env[TEST_HELPER_ENV];
  if (!script || packaged) return {};
  return {
    'test-helper': () => new HelperHost({ engineId: 'test-helper', command: execPath, args: [script, 'test-helper'], env: { ELECTRON_RUN_AS_NODE: '1' } }, { log }),
  };
}

/** What a load returns when a later load replaced it before it finished; the renderer ignores it. */
export type LoadResult = { sampleRate: number; voices: unknown[]; superseded?: undefined } | { superseded: true };
const SUPERSEDED = { superseded: true } as const;

const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function engineId(v: unknown): string {
  if (typeof v !== 'string' || !ENGINE_ID.test(v) || !catalogEntry(v)) throw new Error('Unknown read aloud engine');
  return v;
}

function text(v: unknown, what: string, max = 20_000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be a string of at most ${max} characters`);
  return v;
}

export function registerReadAloudIpc(deps: ReadAloudIpcDeps): { menuItems(wc: WebContents, selection: boolean): MenuItemConstructorOptions[]; dispose(): Promise<void> } {
  const hosts: Record<string, HostFactory> = { ...(deps.hosts ?? {}) };
  const downloads = new ModelDownloads({
    root: path.join(deps.userData, 'read-aloud', 'models'),
    files: (id) => catalogEntry(id)?.files,
  });
  const labStore = new VoiceLabStore(path.join(deps.userData, 'read-aloud', 'voice-lab.json'));
  let labCache: { at: number; status: Promise<VoiceLabStatus> } | null = null;
  const labStatus = (fresh = false): Promise<VoiceLabStatus> => {
    if (!deps.voiceLab) return inspectVoiceLab(null);
    if (fresh || !labCache || Date.now() - labCache.at > 10_000) labCache = { at: Date.now(), status: labStore.folder().then(inspectVoiceLab) };
    return labCache.status;
  };
  const aborts = new Map<string, AbortController>();
  type Current = { id: string; host: ReadAloudHost; ready: Promise<{ sampleRate: number; voices: unknown[] }>; started: boolean; dispose?: () => void; sender?: number };
  let current: Current | null = null;
  const requests = new Map<string, SynthHandle>();
  const crashes = new Map<string, number[]>();
  const menuOn = new Set<number>();
  const menuTarget = new Map<number, { at: number; text: boolean }>();

  const stopCurrent = async () => {
    const c = current;
    current = null;
    for (const h of requests.values()) h.cancel();
    requests.clear();
    if (c) {
      await c.host.stop().catch(() => {});
      c.dispose?.();
    }
  };

  /** Stops and starts helpers one at a time, so two loads never both find the slot empty. */
  let loadChain: Promise<unknown> = Promise.resolve();
  const serial = <T>(step: () => Promise<T>): Promise<T> => {
    const run = loadChain.then(step, step);
    loadChain = run.catch(() => {});
    return run;
  };
  let loadGen = 0;
  /** Stops the engine and any load still on its way, for changes that make the engine unusable. */
  const stopAll = () => {
    loadGen++;
    return serial(stopCurrent);
  };

  /** Builds the host for an engine: a test or built-in factory, or a voice lab helper. */
  const makeHost = async (eid: string): Promise<{ host: ReadAloudHost; modelDir: string; dispose?: () => void }> => {
    const make = hosts[eid];
    if (make) {
      const info = catalogEntry(eid)!;
      const dir = info.files.length ? downloads.dir(eid) : '';
      if (info.files.length && !(await downloads.status(eid)).complete) throw new Error('The model files are not downloaded');
      return { host: make(dir), modelDir: dir };
    }
    if (deps.voiceLab && VOICE_LAB_ENGINES[eid]) {
      const status = await labStatus(true);
      const engine = status.engines[eid];
      if (!status.folder || !engine?.available) throw new Error(engine?.problem ?? 'Choose the voice lab folder in Settings > Read aloud');
      return createVoiceLabHost(status.folder, eid, {
        helperDir: deps.voiceLab.helperDir,
        vaults: deps.voiceLab.vaults?.(),
        testRuntime: deps.voiceLab.testRuntime,
        log: deps.log,
        info: (h) => {
          if (h.t === 'loaded') deps.log?.(`${eid} loaded in ${h.loadSeconds} s, MLX ${h.mlxActiveGb} GB, network attempts ${h.netAttempts}`);
          else if (typeof h.netAttempts === 'number' && h.netAttempts > 0) deps.log?.(`${eid} network attempts ${h.netAttempts}`);
        },
      });
    }
    throw new Error('This engine cannot run here');
  };

  /** Waits before starting an engine that crashed recently, longer each time, and gives up after a few. */
  const backoff = async (eid: string) => {
    const now = Date.now();
    const recent = (crashes.get(eid) ?? []).filter((t) => now - t < CRASH_WINDOW_MS);
    crashes.set(eid, recent);
    if (recent.length > MAX_CRASHES) throw new Error('The voice engine keeps stopping. Choose another engine or restart the app.');
    if (recent.length) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (recent.length - 1))));
  };

  deps.handle('read-aloud:engines', async () => {
    const lab = await labStatus();
    const labIds = Object.entries(lab.engines).filter(([, e]) => e.available).map(([id]) => id);
    return [...Object.keys(hosts), ...labIds].filter((id) => !!catalogEntry(id));
  });

  deps.handle('read-aloud:voice-lab', () => labStatus(true));

  deps.handle('read-aloud:voice-lab-choose', async (e) => {
    if (!deps.voiceLab) throw new Error('The voice lab needs the desktop app');
    const folder = await deps.voiceLab.chooseFolder(e.sender);
    if (!folder) return labStatus();
    const status = await inspectVoiceLab(folder);
    // Keep an unusable choice too, so settings can say what is wrong with it.
    await labStore.setFolder(folder);
    if (current && VOICE_LAB_ENGINES[current.id]) await stopAll();
    await stopChecker();
    labCache = { at: Date.now(), status: Promise.resolve(status) };
    return status;
  });

  deps.handle('read-aloud:voice-lab-clear', async () => {
    if (current && VOICE_LAB_ENGINES[current.id]) await stopAll();
    await stopChecker();
    await labStore.setFolder(null);
    return labStatus(true);
  });

  deps.handle('read-aloud:files', (_e, id: unknown) => downloads.status(engineId(id)));

  deps.handle('read-aloud:download', async (e, id: unknown) => {
    const eid = engineId(id);
    const ctrl = new AbortController();
    aborts.set(eid, ctrl);
    try {
      await downloads.download(eid, (p) => !e.sender.isDestroyed() && e.sender.send('tessera:read-aloud-progress', p), ctrl.signal);
    } finally {
      if (aborts.get(eid) === ctrl) aborts.delete(eid);
    }
  });

  deps.handle('read-aloud:model-file', async (_e, id: unknown, name: unknown) => {
    const buf = await downloads.read(engineId(id), text(name, 'file name', 200));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  deps.handle('read-aloud:cancel-download', (_e, id: unknown) => {
    aborts.get(engineId(id))?.abort();
  });

  deps.handle('read-aloud:remove-files', async (_e, id: unknown) => {
    const eid = engineId(id);
    if (current?.id === eid) await stopAll();
    await downloads.remove(eid);
  });

  /** Windows whose closing releases the engine; one listener per window, however often engines switch. */
  const watched = new Set<number>();
  const watch = (sender: WebContents) => {
    if (watched.has(sender.id)) return;
    watched.add(sender.id);
    const id = sender.id;
    sender.once('destroyed', () => {
      watched.delete(id);
      if (current?.sender === id) void serial(stopCurrent);
      if (checker?.sender === id) void stopChecker();
    });
  };

  deps.handle('read-aloud:load', async (e, id: unknown, voice: unknown): Promise<LoadResult> => {
    const eid = engineId(id);
    const gen = ++loadGen;
    watch(e.sender);
    const entry = await serial(async (): Promise<Current | null> => {
      // A later load arrived while this one waited: it decides what runs, and this engine never starts.
      if (gen !== loadGen) return null;
      if (current?.id === eid && (!current.started || current.host.running)) {
        current.sender = e.sender.id;
        return current;
      }
      const crashed = current?.id === eid;
      // One engine holds memory at a time.
      await stopCurrent();
      if (crashed) {
        crashes.set(eid, [...(crashes.get(eid) ?? []), Date.now()]);
        await backoff(eid);
      }
      if (gen !== loadGen) return null;
      const made = await makeHost(eid);
      if (gen !== loadGen) {
        made.dispose?.();
        return null;
      }
      const { host } = made;
      const v = typeof voice === 'string' && voice.length <= 200 ? voice : undefined;
      const ready = (async () => {
        const r = await host.start();
        await host.load(made.modelDir, v);
        return r;
      })();
      const next: Current = { id: eid, host, ready, started: false, dispose: made.dispose, sender: e.sender.id };
      void ready.then(() => { next.started = true; }, () => {});
      current = next;
      return next;
    });
    if (!entry) return SUPERSEDED;
    try {
      const r = await entry.ready;
      return current === entry ? r : SUPERSEDED;
    } catch (err) {
      // The user moved to another engine while this one loaded: its helper was stopped on purpose.
      if (current !== entry) return SUPERSEDED;
      await serial(async () => {
        if (current === entry) await stopCurrent();
      });
      throw err;
    }
  });

  deps.handle('read-aloud:unload', (_e, id: unknown) => serial(async () => {
    // A release of an engine the user already left must not stop the one that replaced it.
    if (typeof id === 'string' && current && current.id !== id) return;
    await stopCurrent();
  }));

  deps.handle('read-aloud:synthesize', (e, rid: unknown, id: unknown, body: unknown, voice: unknown, context: unknown, attempt: unknown) => {
    const requestId = text(rid, 'request id', 100);
    const eid = engineId(id);
    if (current?.id !== eid) throw new Error('The engine is not loaded');
    if (!current.host.running) throw new Error(ENGINE_STOPPED);
    const host = current.host;
    const ctx = context && typeof context === 'object' ? (context as { before?: unknown; after?: unknown }) : undefined;
    const tries = attempt === 1 ? 1 : 0;
    const handle = host.synthesize(requestId, text(body, 'text'), text(voice, 'voice', 200), ctx ? { before: typeof ctx.before === 'string' ? ctx.before.slice(0, 2000) : undefined, after: typeof ctx.after === 'string' ? ctx.after.slice(0, 2000) : undefined } : undefined, tries);
    requests.set(requestId, handle);
    const send = (ev: SynthEvent | { type: 'done' } | { type: 'error'; message: string }) => {
      if (!e.sender.isDestroyed()) e.sender.send('tessera:read-aloud-event', requestId, ev);
    };
    void (async () => {
      try {
        for await (const ev of handle.events) send(ev);
        send({ type: 'done' });
      } catch (err) {
        // The helper died under this request: report it in plain words; the next load restarts it.
        const died = current?.host === host && !host.running;
        send({ type: 'error', message: died ? ENGINE_STOPPED : (err as Error).message });
      } finally {
        requests.delete(requestId);
      }
    })();
  });

  /** The recognition helper runs beside the engine, started by the first check and kept until stopped. */
  type Checker = { ready: Promise<{ host: ReadAloudHost; dispose: () => void }>; sender: number };
  let checker: Checker | null = null;
  const stopChecker = async () => {
    const c = checker;
    checker = null;
    if (!c) return;
    const made = await c.ready.catch(() => null);
    if (!made) return;
    await made.host.stop().catch(() => {});
    made.dispose();
  };
  /** Starts the recognition helper once; concurrent checks share the pending start. */
  const startChecker = (sender: WebContents): Checker => {
    const ready = (async () => {
      const status = deps.voiceLab ? await labStatus(true) : null;
      if (!deps.voiceLab || !status?.folder || !status.valid) throw new Error('The recognition check needs the voice lab folder');
      const made = await createVoiceLabHost(status.folder, VOICE_LAB_CHECKER_ID, { helperDir: deps.voiceLab.helperDir, vaults: deps.voiceLab.vaults?.(), testRuntime: deps.voiceLab.testRuntime, log: deps.log, startTimeoutMs: 60_000 });
      try {
        await made.host.start();
        await made.host.load(made.modelDir);
      } catch (err) {
        await made.host.stop().catch(() => {});
        made.dispose();
        throw err;
      }
      return made;
    })();
    const c: Checker = { ready, sender: sender.id };
    ready.catch(() => { if (checker === c) checker = null; });
    return c;
  };

  deps.handle('read-aloud:check', async (e, rid: unknown, samples: unknown, sampleRate: unknown) => {
    const requestId = text(rid, 'request id', 100);
    if (!(samples instanceof Float32Array) || samples.length > 48_000 * 120 || typeof sampleRate !== 'number' || !(sampleRate >= 8000 && sampleRate <= 96_000)) throw new Error('Invalid check request');
    // A helper that died (crash or check timeout) is replaced by the next check.
    if (checker && !(await checker.ready.then((m) => m.host.running, () => false)) && checker) await stopChecker();
    if (!checker) {
      watch(e.sender);
      checker = startChecker(e.sender);
    }
    const c = checker;
    const made = await c.ready;
    try {
      return await made.host.check(requestId, samples, sampleRate);
    } catch (err) {
      if (!made.host.running && checker === c) await stopChecker();
      throw err;
    }
  });

  deps.handle('read-aloud:stop-check', () => stopChecker());

  deps.on('read-aloud:cancel', (_e, rid) => {
    if (typeof rid === 'string') requests.get(rid)?.cancel();
  });

  deps.on('read-aloud:context-menu', (e, on) => {
    if (on) menuOn.add(e.sender.id);
    else menuOn.delete(e.sender.id);
  });

  deps.on('read-aloud:menu-target', (e, isText) => {
    menuTarget.set(e.sender.id, { at: Date.now(), text: isText === true });
  });

  return {
    /** Entries for the native context menu when the click was on note text. */
    menuItems(wc, selection) {
      const t = menuTarget.get(wc.id);
      if (!menuOn.has(wc.id) || !t || !t.text || Date.now() - t.at > 2000) return [];
      const run = (id: string) => () => wc.send('tessera:command', id);
      return selection
        ? [{ label: 'Read Selection Aloud', click: run('read-aloud:read-from-here') }]
        : [
            { label: 'Read Aloud from Here', click: run('read-aloud:read-from-here') },
            { label: 'Read Section Aloud', click: run('read-aloud:read-section-here') },
          ];
    },
    dispose: () => Promise.all([stopAll(), stopChecker()]).then(() => {}),
  };
}
