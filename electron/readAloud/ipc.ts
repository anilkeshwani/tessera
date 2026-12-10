import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import { catalogEntry, ENGINE_CATALOG } from '../../src/features/readAloud/engines/catalog';
import type { EngineBudget, EngineInfo, SynthEvent } from '../../src/features/readAloud/engines/types';
import { ModelDownloads, type DownloadProgress } from './downloads';
import { DOWNLOADABLE_ENGINES, engineFiles, folderUrl, type DownloadableEngine } from './engineFiles';
import { HelperHost } from './helperHost';
import type { ReadAloudHost, SynthHandle } from './host';
import { measureEngine, machineName, startBackgroundLoad, type EngineMeasurement } from './measure';
import { ENGINE_RUNTIMES, RUNTIME_PARTS } from './runtimeCatalog';
import { createPackHost, RuntimePacks, type EngineRuntime, type RuntimePart } from './runtimePacks';
import { createLabHost, createVoiceLabHost, gpuLoadCommand, inspectVoiceLabs, labRuntime, VOICE_LAB_CHECKER_ID, VOICE_LAB_ENGINES, VoiceLabStore, type LabEngineSpec, type VoiceLabsStatus } from './voiceLab';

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
  /** Tests only: other downloadable engines, HTTP from loopback and another processor type. */
  downloadable?: {
    engines?: Record<string, DownloadableEngine>;
    allowHttpLoopback?: boolean;
    arch?: string;
    /** Other runtime packs, and another macOS version (its major number). */
    runtimes?: { parts: Record<string, RuntimePart>; engines: Record<string, EngineRuntime> };
    macOS?: number;
  };
}

/** Where a downloadable engine stands on this Mac, for the settings list. */
export interface DownloadableStatus {
  engineId: string;
  /** False when this Mac cannot run the engine. */
  supported: boolean;
  /** Whether something on this Mac can run the files: the app window for a renderer engine, a runtime pack it can download, or a voice lab folder. */
  runtime: boolean;
  /** Why the engine cannot be downloaded or run here, in plain words. */
  reason?: string;
  complete: boolean;
  totalBytes: number;
  presentBytes: number;
  /** Bytes of files whose download stopped partway. */
  partialBytes: number;
  /** A download of this engine is running. */
  downloading: boolean;
  /** Where the files come from: one line per repository and revision. */
  sources: { name: string; url: string; files: number; bytes: number }[];
  /** Bytes of the model files alone; `totalBytes` adds the runtime parts still to fetch. */
  modelBytes: number;
  /**
   * The engine's runtime pack, when it has one: every part with its source, size and license,
   * whether it is already installed, and whether another engine uses it too.
   */
  runtimeParts?: { name: string; version: string; license: string; url: string; bytes: number; unpackedBytes: number; installed: boolean; shared: boolean }[];
  /** License and use notes the download dialog shows in full. */
  notices?: string[];
}

const DAMAGED = 'The model folder cannot be read. Remove it and download again.';
const NOT_FOR_THIS_MAC = 'Not for this Mac: it needs Apple silicon.';
const NO_RUNTIME = 'No chosen voice lab folder can run this engine.';
const notForThisMacOS = (major: number) => `Not for this Mac: it needs macOS ${major} or later.`;

/** The macOS major version from the Darwin kernel version: Darwin 23 is macOS 14, Darwin 25 is macOS 26. */
export function macOSMajor(release = os.release()): number {
  const darwin = Number(release.split('.')[0]);
  return darwin >= 25 ? darwin + 1 : darwin - 9;
}

/** Shown in the player when a helper dies; the next request starts it again. */
/** Path prefix under the app's origin where an installed renderer engine fetches its model files. */
export const MODEL_ROUTE = '/read-aloud-model/';
const MODEL_PATH = /^\/read-aloud-model\/([a-z0-9][a-z0-9-]{0,63})\/([A-Za-z0-9._\/-]{1,200})$/;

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

/**
 * What a load returns: the engine's figures; `superseded` when a later load replaced it before it
 * finished (the renderer ignores it); or `failed` when the user must change something first.
 */
export type LoadResult =
  | { sampleRate: number; voices: unknown[]; superseded?: undefined }
  | { superseded: true }
  | { failed: 'no-lab' | 'keeps-stopping'; message: string };
const SUPERSEDED = { superseded: true } as const;

/** A load failure the renderer handles by its code; it crosses IPC as data, not as an error message. */
class LoadFailure extends Error {
  constructor(readonly code: 'no-lab' | 'keeps-stopping', message: string) {
    super(message);
  }
}

export const NO_LAB_FOLDER = 'Choose the voice lab folder in settings.';
const KEEPS_STOPPING = 'The voice engine keeps stopping. Choose another engine or restart the app.';

/** Ids no lab manifest may take: every engine the app itself knows. */
const RESERVED_IDS = new Set([...ENGINE_CATALOG.map((e) => e.id), VOICE_LAB_CHECKER_ID]);

const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function engineId(v: unknown, labIds?: ReadonlySet<string>): string {
  if (typeof v !== 'string' || !ENGINE_ID.test(v) || !(catalogEntry(v) || labIds?.has(v))) throw new Error('Unknown read aloud engine');
  return v;
}

function text(v: unknown, what: string, max = 20_000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be a string of at most ${max} characters`);
  return v;
}

export interface ReadAloudMain {
  menuItems(wc: WebContents, selection: boolean): MenuItemConstructorOptions[];
  /** Answers a request under `MODEL_ROUTE` with one verified file of an installed renderer engine, streamed from disk. */
  modelFile(pathname: string, method?: string): Promise<Response>;
  dispose(): Promise<void>;
}

export function registerReadAloudIpc(deps: ReadAloudIpcDeps): ReadAloudMain {
  const hosts: Record<string, HostFactory> = { ...(deps.hosts ?? {}) };
  const packs = deps.downloadable?.engines ?? DOWNLOADABLE_ENGINES;
  const arch = deps.downloadable?.arch ?? process.arch;
  const pack = (id: string): DownloadableEngine | undefined => (Object.hasOwn(packs, id) && catalogEntry(id)?.downloadable ? packs[id] : undefined);
  const downloads = new ModelDownloads({
    root: path.join(deps.userData, 'read-aloud', 'models'),
    files: (id) => { const p = pack(id); return p ? engineFiles(p) : catalogEntry(id)?.files; },
    allowHttpLoopback: deps.downloadable?.allowHttpLoopback,
  });
  const runtimeCatalog = deps.downloadable?.runtimes ?? { parts: RUNTIME_PARTS, engines: ENGINE_RUNTIMES };
  const runtimes = new RuntimePacks({
    root: path.join(deps.userData, 'read-aloud', 'runtime'),
    ...runtimeCatalog,
    allowHttpLoopback: deps.downloadable?.allowHttpLoopback,
  });
  const macOS = deps.downloadable?.macOS ?? macOSMajor();
  /** The runtime pack of a downloadable engine, on the desktop app only. */
  const runtimeOf = (id: string): EngineRuntime | undefined => (deps.voiceLab && pack(id) ? runtimes.engine(id) : undefined);
  /** How many engines' packs hold each runtime part. */
  const partUsers = new Map<string, number>();
  for (const id of Object.keys(runtimeCatalog.engines)) for (const part of runtimes.partIds(id)) partUsers.set(part, (partUsers.get(part) ?? 0) + 1);
  const labStore = new VoiceLabStore(path.join(deps.userData, 'read-aloud', 'voice-lab.json'));
  const measuredFile = path.join(deps.userData, 'read-aloud', 'measured.json');
  type Labs = { status: VoiceLabsStatus; specs: Map<string, LabEngineSpec> };
  let labCache: { at: number; labs: Promise<Labs> } | null = null;
  /** Ids of the manifest engines in the last lab check, which `engineId` accepts besides the catalog. */
  let labIds = new Set<string>();
  const labs = (fresh = false): Promise<Labs> => {
    if (!deps.voiceLab) return inspectVoiceLabs([], RESERVED_IDS);
    if (fresh || !labCache || Date.now() - labCache.at > 10_000) {
      const next = labStore.folders().then((folders) => inspectVoiceLabs(folders, RESERVED_IDS));
      labCache = { at: Date.now(), labs: next };
      void next.then((l) => { labIds = new Set(l.status.infos.map((i) => i.id)); }, () => {});
    }
    return labCache.labs;
  };
  const measured = async (): Promise<Record<string, EngineBudget>> => {
    try {
      const v = JSON.parse(await readFile(measuredFile, 'utf8')) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, EngineBudget>) : {};
    } catch {
      return {};
    }
  };
  const labStatus = async (fresh = false) => ({ ...(await labs(fresh)).status, measured: await measured() });
  /** True for an engine that runs from a lab folder: built in or from a manifest. */
  const isLab = (id: string) => !!VOICE_LAB_ENGINES[id] || labIds.has(id);
  const downloadableStatus = async (id: string, l: Labs): Promise<DownloadableStatus> => {
    const p = pack(id)!;
    const rt = runtimeOf(id);
    const archOk = p.arch.includes(arch) && (!rt || rt.arch.includes(arch));
    const supported = archOk && (!rt || macOS >= rt.minMacOS);
    // A renderer engine runs in the app window and an engine with a runtime pack from it; any other needs a voice lab folder's Python.
    const runtime = supported && (!!p.renderer || !!rt || !!(await labRuntime(l.specs, p.runsWith)));
    // A folder that cannot be read (a link, a file in its place) must not hide the other engines.
    const files = await downloads.status(id).catch(() => null);
    const rs = rt && supported ? await runtimes.status(id).catch(() => null) : undefined;
    const modelBytes = p.folders.reduce((n, f) => n + f.files.reduce((m, x) => m + x[1], 0), 0);
    return {
      engineId: id, supported, runtime,
      reason: !archOk ? NOT_FOR_THIS_MAC : !supported ? notForThisMacOS(rt!.minMacOS) : !files || rs === null ? DAMAGED : !runtime ? NO_RUNTIME : undefined,
      complete: !!files?.complete && (!rt || !!rs?.complete),
      totalBytes: modelBytes + (rs?.missingBytes ?? 0), modelBytes, presentBytes: files?.presentBytes ?? 0,
      // An unreadable folder counts as leftovers, so settings still offer Remove.
      partialBytes: (files ? files.files.reduce((n, f) => n + f.partialBytes, 0) : 1) + (rs === null ? 1 : rs?.pendingBytes ?? 0),
      downloading: aborts.has(id),
      sources: p.folders.map((f) => ({ name: f.repo, url: folderUrl(f), files: f.files.length, bytes: f.files.reduce((n, x) => n + x[1], 0) })),
      runtimeParts: rs?.parts.map(({ id: part, ...rest }) => ({ ...rest, shared: (partUsers.get(part) ?? 0) > 1 })),
      notices: rt?.notices,
    };
  };
  const knownId = (v: unknown) => engineId(v, labIds);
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
    const p = pack(eid);
    if (p?.renderer) throw new Error('This engine runs in the app window');
    const rt = runtimeOf(eid);
    if (deps.voiceLab && p && rt) {
      if (!p.arch.includes(arch) || !rt.arch.includes(arch)) throw new Error(NOT_FOR_THIS_MAC);
      if (macOS < rt.minMacOS) throw new Error(notForThisMacOS(rt.minMacOS));
      if (!(await downloads.status(eid)).complete) throw new Error('The model files are not downloaded');
      const dir = downloads.dir(eid);
      const modelDirs = p.folders.map((f) => path.join(dir, f.dir));
      // The helper may read these folders, so each must really lie inside the engine's own folder.
      const inside = (await realpath(dir)) + path.sep;
      for (const d of modelDirs) if (!(await realpath(d)).startsWith(inside)) throw new Error('Invalid model directory');
      return createPackHost(rt, await runtimes.paths(eid), {
        helperDir: deps.voiceLab.helperDir,
        vaults: deps.voiceLab.vaults?.(),
        testRuntime: deps.voiceLab.testRuntime,
        log: deps.log,
        engineId: eid,
        modelDirs,
        info: (h) => {
          if (typeof h.netAttempts === 'number' && h.netAttempts > 0) deps.log?.(`${eid} network attempts ${h.netAttempts}`);
        },
      });
    }
    if (deps.voiceLab && p) {
      if (!p.arch.includes(arch)) throw new Error(NOT_FOR_THIS_MAC);
      if (!(await downloads.status(eid)).complete) throw new Error('The model files are not downloaded');
      const { status, specs } = await labs(true);
      if (!status.folders.length) throw new LoadFailure('no-lab', NO_LAB_FOLDER);
      // The runtime seam: a shipped or downloaded runtime would be tried here before the lab's.
      const spec = await labRuntime(specs, p.runsWith);
      if (!spec) throw new Error(NO_RUNTIME);
      const dir = downloads.dir(eid);
      const modelDirs = p.folders.map((f) => path.join(dir, f.dir));
      // The helper may read these folders, so each must really lie inside the engine's own folder.
      const inside = (await realpath(dir)) + path.sep;
      for (const d of modelDirs) if (!(await realpath(d)).startsWith(inside)) throw new Error('Invalid model directory');
      return createLabHost(spec, {
        helperDir: deps.voiceLab.helperDir,
        vaults: deps.voiceLab.vaults?.(),
        testRuntime: deps.voiceLab.testRuntime,
        log: deps.log,
        engineId: eid,
        modelDirs,
      });
    }
    if (deps.voiceLab && isLab(eid)) {
      const { status, specs } = await labs(true);
      if (!status.folders.length) throw new LoadFailure('no-lab', NO_LAB_FOLDER);
      const engine = status.engines[eid];
      const spec = specs.get(eid);
      if (!spec || !engine?.available) throw new Error(engine?.problem ?? 'No chosen voice lab folder offers this engine');
      return createLabHost(spec, {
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
    if (recent.length > MAX_CRASHES) throw new LoadFailure('keeps-stopping', KEEPS_STOPPING);
    if (recent.length) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (recent.length - 1))));
  };

  /** Catalog ids, plus each lab manifest engine as its validated description. */
  deps.handle('read-aloud:engines', async (): Promise<(string | EngineInfo)[]> => {
    const l = await labs();
    const { status } = l;
    const infos = new Map(status.infos.map((i) => [i.id, i]));
    const available = Object.entries(status.engines).filter(([, e]) => e.available).map(([id]) => id);
    const offers: (string | EngineInfo)[] = Object.keys(hosts).filter((id) => !!catalogEntry(id));
    // A downloadable engine is offered once its files are installed and something can run them.
    const ids = Object.keys(packs).filter((id) => !!pack(id) && (!!deps.voiceLab || !!pack(id)!.renderer));
    for (const s of await Promise.all(ids.map((id) => downloadableStatus(id, l)))) {
      if (s.complete && s.runtime) offers.push(s.engineId);
    }
    for (const id of available) {
      if (catalogEntry(id)) offers.push(id);
      else if (infos.has(id)) offers.push(infos.get(id)!);
    }
    return offers;
  });

  /**
   * The downloadable engines and where each stands. Empty when nothing here could run any of them:
   * no engine for the app window, no engine with a runtime pack, no lab folder chosen and no files
   * left to remove.
   */
  deps.handle('read-aloud:downloadable', async (): Promise<DownloadableStatus[]> => {
    const l = await labs(true);
    const ids = Object.keys(packs).filter((id) => !!pack(id));
    const all = await Promise.all(ids.map((id) => downloadableStatus(id, l)));
    return l.status.folders.length || ids.some((id) => !!runtimeOf(id)) || all.some((s) => s.runtime || s.presentBytes + s.partialBytes > 0) ? all : [];
  });

  deps.handle('read-aloud:voice-lab', () => labStatus(true));

  /** A change of folders can take away the running engine's files: stop lab helpers first. */
  const changeFolders = async (folders: string[]) => {
    if (current && (isLab(current.id) || pack(current.id))) await stopAll();
    await stopChecker();
    await labStore.setFolders(folders);
    return labStatus(true);
  };

  deps.handle('read-aloud:voice-lab-choose', async (e) => {
    if (!deps.voiceLab) throw new Error('The voice lab needs the desktop app');
    const folder = await deps.voiceLab.chooseFolder(e.sender);
    if (!folder) return labStatus();
    // Keep an unusable choice too, so settings can say what is wrong with it.
    const folders = await labStore.folders();
    return changeFolders(folders.includes(folder) ? folders : [...folders, folder].slice(-8));
  });

  deps.handle('read-aloud:voice-lab-clear', async (_e, folder: unknown) => {
    const folders = await labStore.folders();
    return changeFolders(typeof folder === 'string' ? folders.filter((f) => f !== folder) : []);
  });

  /**
   * "Measure engines on this Mac": one engine at a time, nothing else loaded, in the same queue as
   * loads so a read cannot start an engine halfway. Figures go to measured.json in the app's data folder.
   */
  deps.handle('read-aloud:measure', async (e) => {
    if (!deps.voiceLab) throw new Error('Measuring engines needs the desktop app');
    const voiceLab = deps.voiceLab;
    loadGen++;
    return serial(async () => {
      await stopCurrent();
      await stopChecker();
      const { status, specs } = await labs(true);
      const say = (line: string) => {
        deps.log?.(line);
        if (!e.sender.isDestroyed()) e.sender.send('tessera:read-aloud-measure', line);
      };
      const infos = new Map(status.infos.map((i) => [i.id, i]));
      const gpuFolder = status.labs.find((l) => l.valid && !l.manifest)?.folder;
      const results: { engineId: string; budget?: EngineBudget; error?: string; measurement?: EngineMeasurement }[] = [];
      const opts = { helperDir: voiceLab.helperDir, vaults: voiceLab.vaults?.(), testRuntime: voiceLab.testRuntime, log: deps.log };
      for (const [id, spec] of specs) {
        if (!status.engines[id]?.available) continue;
        const info = catalogEntry(id) ?? infos.get(id);
        say(`Measuring ${info?.name ?? id}`);
        const gpu = gpuFolder ? await gpuLoadCommand(gpuFolder, opts).catch(() => null) : null;
        try {
          const m = await measureEngine(id, {
            make: async () => {
              const seen: { mlxGb?: number } = {};
              const made = await createLabHost(spec, { ...opts, info: (h) => { if (h.t === 'loaded' && typeof h.mlxActiveGb === 'number') seen.mlxGb = h.mlxActiveGb; } });
              return { ...made, info: seen };
            },
            voice: info?.voices[0]?.id ?? '',
            load: () => startBackgroundLoad({ node: process.execPath, nodeEnv: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, gpu: gpu ?? undefined }),
            machine: machineName(),
          });
          results.push({ engineId: id, budget: m.budget, measurement: m });
          say(`${info?.name ?? id}: ${m.budget.realTimeFactor}x idle, ${m.budget.loadedRealTimeFactor}x under load, ${m.budget.memoryMb} MB`);
        } catch (err) {
          results.push({ engineId: id, error: (err as Error).message });
          say(`${info?.name ?? id} failed: ${(err as Error).message}`);
        } finally {
          gpu?.dispose();
        }
      }
      const kept = await measured();
      for (const r of results) if (r.budget) kept[r.engineId] = r.budget;
      await mkdir(path.dirname(measuredFile), { recursive: true });
      await writeFile(measuredFile, JSON.stringify(kept, null, 2));
      return results;
    });
  });

  deps.handle('read-aloud:files', (_e, id: unknown) => downloads.status(engineId(id)));

  /**
   * Starts a download, or joins the one already running for the engine. With `join` it only joins:
   * settings reopened during a download follow it without ever starting one.
   */
  deps.handle('read-aloud:download', async (e, id: unknown, join: unknown) => {
    const eid = engineId(id);
    // Read before any await: a join must share the running download's controller, or Cancel is lost.
    let ctrl = aborts.get(eid);
    if (!ctrl) {
      if (join === true) return;
      if (pack(eid)) {
        // No download for an engine that could not run here afterwards.
        const s = await downloadableStatus(eid, await labs(true));
        if (s.reason) throw new Error(s.reason);
      }
      ctrl = aborts.get(eid) ?? new AbortController();
      aborts.set(eid, ctrl);
    }
    const send = (p: DownloadProgress) => !e.sender.isDestroyed() && e.sender.send('tessera:read-aloud-progress', p);
    try {
      if (!runtimeOf(eid)) {
        await downloads.download(eid, send, ctrl.signal);
        return;
      }
      // One progress figure for both halves: the model files, then the runtime parts still missing.
      const modelBytes = (await downloads.status(eid)).totalBytes;
      const runtimeBytes = (await runtimes.status(eid)).missingBytes;
      const overallTotal = modelBytes + runtimeBytes;
      await downloads.download(eid, (p) => send({ ...p, overallTotal }), ctrl.signal);
      await runtimes.install(eid, (received, total, file) => send({
        engineId: eid, file, received, total, overallReceived: modelBytes + Math.min(received, runtimeBytes), overallTotal,
      }), ctrl.signal);
      await sweepRuntimes();
    } finally {
      if (aborts.get(eid) === ctrl) aborts.delete(eid);
    }
  });

  /** Deletes runtime parts no installed or downloading engine needs: after a removal or a pack update. */
  const sweepRuntimes = async () => {
    if (!deps.voiceLab) return;
    await runtimes.sweep([...new Set([...(await downloads.installed()), ...aborts.keys()])]);
  };

  deps.handle('read-aloud:model-file', async (_e, id: unknown, name: unknown) => {
    const buf = await downloads.read(engineId(id), text(name, 'file name', 200));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  deps.handle('read-aloud:cancel-download', (_e, id: unknown) => {
    aborts.get(engineId(id))?.abort();
  });

  deps.handle('read-aloud:remove-files', async (_e, id: unknown) => {
    const eid = engineId(id);
    aborts.get(eid)?.abort();
    if (current?.id === eid) await stopAll();
    await downloads.remove(eid);
    if (runtimeOf(eid)) await sweepRuntimes();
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
    await labs();
    const eid = knownId(id);
    try {
      return await load(e, eid, voice);
    } catch (err) {
      if (err instanceof LoadFailure) return { failed: err.code, message: err.message };
      throw err;
    }
  });

  const load = async (e: IpcMainInvokeEvent, eid: string, voice: unknown): Promise<LoadResult> => {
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
  };

  deps.handle('read-aloud:unload', (_e, id: unknown) => serial(async () => {
    // A release of an engine the user already left must not stop the one that replaced it.
    if (typeof id === 'string' && current && current.id !== id) return;
    await stopCurrent();
  }));

  deps.handle('read-aloud:synthesize', (e, rid: unknown, id: unknown, body: unknown, voice: unknown, context: unknown, attempt: unknown) => {
    const requestId = text(rid, 'request id', 100);
    const eid = knownId(id);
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
      const status = deps.voiceLab ? (await labs(true)).status : null;
      const folder = status?.labs.find((l) => l.valid && !l.manifest)?.folder;
      if (!deps.voiceLab || !folder) throw new Error('The recognition check needs the voice lab folder');
      const made = await createVoiceLabHost(folder, VOICE_LAB_CHECKER_ID, { helperDir: deps.voiceLab.helperDir, vaults: deps.voiceLab.vaults?.(), testRuntime: deps.voiceLab.testRuntime, log: deps.log, startTimeoutMs: 60_000 });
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
    async modelFile(pathname, method = 'GET') {
      const m = MODEL_PATH.exec(pathname);
      if (!m || !pack(m[1])?.renderer || (method !== 'GET' && method !== 'HEAD')) return new Response('not found', { status: 404 });
      try {
        const file = await downloads.locate(m[1], m[2]);
        // The stream reads the handle that was checked, so a link swapped in after the check is not followed.
        const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
        const stat = await handle.stat().catch(() => null);
        if (!stat?.isFile() || stat.size !== file.bytes || method === 'HEAD') await handle.close();
        if (!stat?.isFile() || stat.size !== file.bytes) return new Response('not found', { status: 404 });
        const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.bytes), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
        return new Response(method === 'HEAD' ? null : (Readable.toWeb(handle.createReadStream()) as ReadableStream), { status: 200, headers });
      } catch {
        return new Response('not found', { status: 404 });
      }
    },
    dispose: () => Promise.all([stopAll(), stopChecker()]).then(() => {}),
  };
}
