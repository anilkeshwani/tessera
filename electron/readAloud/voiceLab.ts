import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { EngineInfo } from '../../src/features/readAloud/engines/types';
import { HelperHost, sandboxedCommand } from './helperHost';
import type { HostOptions } from './host';
import { LAB_MANIFEST, MAX_MANIFEST_BYTES, parseLabManifest, SANDBOX_ALLOWANCES, type ManifestEngine } from './labManifest';

/**
 * The voice lab trial: neural engines that run from a lab folder the user picks (its Python
 * environment and model weights), through the helper that ships in `electron/readAloud/voiceLab/`.
 * Nothing is downloaded or installed. See docs/READ_ALOUD.md, "Voice lab trial".
 */

export interface VoiceLabEngineLayout {
  /** Engine name the helper knows. */
  helperName: string;
  /** Model folder under `models/`; `models/<dir>.manifest.json` lists its files. */
  dir: string;
  /** Other model folders the engine reads, each with its own manifest. */
  extra?: string[];
  /** Python environment under `env/`. */
  env: 'notorch' | 'mlx';
}

/** Catalog engine id to lab layout. Kokoro needs `misaki` and spaCy, which only `env/mlx` has. */
export const VOICE_LAB_ENGINES: Record<string, VoiceLabEngineLayout> = {
  'lab-ming': { helperName: 'ming', dir: 'ming-3.0-tts-0.5b-bf16', env: 'notorch' },
  'lab-breeze': { helperName: 'breeze', dir: 'breeze-tts-2-mlx-4bit', env: 'notorch' },
  'lab-voxtral': { helperName: 'voxtral', dir: 'voxtral-4b-tts-mlx-4bit', env: 'notorch' },
  'lab-qwen3': { helperName: 'qwen3', dir: 'qwen3-tts-1.7b-customvoice-8bit', env: 'notorch' },
  'lab-phonon': { helperName: 'phonon', dir: 'phonon-31m-en', extra: ['phonon-voices'], env: 'notorch' },
  'lab-kokoro': { helperName: 'kokoro', dir: 'kokoro-82m-bf16', env: 'mlx' },
};

/** The speech recognizer behind the optional recognition check: the lab's Whisper, which needs `mlx_whisper` from env/mlx. */
export const VOICE_LAB_CHECKER_ID = 'whisper-check';
const VOICE_LAB_CHECKER: VoiceLabEngineLayout = { helperName: 'whisper-check', dir: 'whisper-medium.en-mlx', env: 'mlx' };

export interface VoiceLabEngineStatus {
  available: boolean;
  /** Bytes on disk according to the manifests. */
  bytes: number;
  problem?: string;
}

export interface VoiceLabStatus {
  folder: string | null;
  /** True when the folder has a lab layout. Engines may still be missing. */
  valid: boolean;
  problems: string[];
  /** The folder describes its engines in `engines.json`. */
  manifest: boolean;
  engines: Record<string, VoiceLabEngineStatus>;
  /** How to start each engine the folder offers. */
  specs: LabEngineSpec[];
  /** Descriptions of the folder's manifest engines. */
  infos: EngineInfo[];
}

export interface ResolvedEnv {
  /** The environment's `bin/python`, as the helper is started. */
  python: string;
  /** The programs the sandbox lets the helper run: `python` and the interpreter it resolves to. */
  executables: string[];
  /** Real folders the interpreter reads: the environment and the base Python it points to. */
  readRoots: string[];
  /** Paths as written, before symlinks resolve; the sandbox lets the helper look up their folders. */
  links: string[];
}

/** Folders the helper must never read, however a lab folder describes its Python. */
export interface ReadGuard {
  home: string;
  vaults: string[];
}

const contains = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);

/** True for a CPython install prefix: `lib/python3.X/os.py`, the landmark CPython itself looks for. */
async function isPythonPrefix(prefix: string): Promise<boolean> {
  const lib = await readdir(path.join(prefix, 'lib')).catch(() => [] as string[]);
  for (const name of lib) if (/^python3\.\d+$/.test(name) && (await isFile(path.join(prefix, 'lib', name, 'os.py')))) return true;
  return false;
}

async function realOrSelf(p: string): Promise<string> {
  return realpath(p).catch(() => path.resolve(p));
}

/** The guard for this machine: the home folder and the vaults the app knows. */
export async function readGuard(vaults: string[] = []): Promise<ReadGuard> {
  return { home: await realOrSelf(os.homedir()), vaults: await Promise.all(vaults.map(realOrSelf)) };
}

interface ManifestEntry { file: string; size: number }

async function isFile(p: string): Promise<boolean> {
  return stat(p).then((s) => s.isFile(), () => false);
}

async function isDir(p: string): Promise<boolean> {
  return stat(p).then((s) => s.isDirectory(), () => false);
}

/**
 * Reads `home` from the environment's pyvenv.cfg and resolves symlinks, since the sandbox matches
 * real paths. A crafted lab could name any folder as its Python, so each folder the helper would
 * read must be a Python install and must not be or hold the home folder or a vault.
 */
export async function resolveEnv(folder: string, env: string, guard?: ReadGuard): Promise<ResolvedEnv> {
  const g = guard ?? (await readGuard());
  const root = path.join(folder, 'env', env);
  const python = path.join(root, 'bin', 'python');
  const cfg = await readFile(path.join(root, 'pyvenv.cfg'), 'utf8');
  const home = /^home\s*=\s*(.+)$/m.exec(cfg)?.[1]?.trim();
  if (!home || !path.isAbsolute(home)) throw new Error(`env/${env}/pyvenv.cfg names no base Python`);
  const realPython = await realpath(python);
  // `home` is the base interpreter's bin folder; its parent holds the standard library.
  const base = path.dirname(await realpath(home));
  const prefix = path.dirname(path.dirname(realPython));
  const envRoot = await realpath(root);
  for (const dir of new Set([base, prefix])) {
    if (!(await isPythonPrefix(dir))) throw new Error(`${dir} is not a Python installation`);
  }
  for (const dir of new Set([envRoot, base, prefix])) checkReadRoot(dir, g);
  return {
    python,
    executables: [...new Set([python, realPython])],
    readRoots: [...new Set([envRoot, base, prefix])],
    links: [...new Set([python, home])],
  };
}

/** Throws for a folder the helper must not read: one that is or holds the home folder or a vault. */
export function checkReadRoot(dir: string, g: ReadGuard): void {
  if (contains(dir, g.home)) throw new Error(`${dir} is or holds the home folder, so the helper may not read it`);
  for (const vault of g.vaults) {
    if (contains(dir, vault)) throw new Error(`${dir} is or holds a vault, so the helper may not read it`);
  }
}

/**
 * The extra program automated tests run in place of Python (Node running the fake helper), taken
 * from the environment only in an unpackaged build, as `TEST_HELPER_ENV` is.
 */
export const VOICE_LAB_TEST_RUNTIME_ENV = 'TESSERA_VOICE_LAB_TEST_RUNTIME';

export function voiceLabTestRuntime(env: NodeJS.ProcessEnv, packaged: boolean): string | undefined {
  const runtime = env[VOICE_LAB_TEST_RUNTIME_ENV];
  return !packaged && runtime && path.isAbsolute(runtime) ? runtime : undefined;
}

async function manifestBytes(file: string, dir: string): Promise<number> {
  const entries = JSON.parse(await readFile(file, 'utf8')) as ManifestEntry[];
  if (!Array.isArray(entries) || !entries.length) throw new Error('empty manifest');
  let bytes = 0;
  for (const e of entries) {
    if (typeof e?.file !== 'string' || typeof e.size !== 'number') throw new Error('malformed manifest');
    const s = await stat(path.join(dir, e.file)).catch(() => null);
    if (!s?.isFile()) throw new Error(`missing ${e.file}`);
    if (s.size !== e.size) throw new Error(`${e.file} has the wrong size`);
    bytes += e.size;
  }
  return bytes;
}

/** One engine a lab folder offers, with what it takes to start its helper. */
export type LabEngineSpec =
  | { id: string; folder: string; kind: 'builtin'; layout: VoiceLabEngineLayout }
  | { id: string; folder: string; kind: 'manifest'; engine: ManifestEngine };

/** Checks a model folder against its manifest and returns its real path and size. */
async function modelFolder(root: string, dir: string): Promise<{ path: string; bytes: number }> {
  const full = path.join(root, 'models', dir);
  if (!(await isDir(full))) throw new Error(`Model folder missing: models/${dir}`);
  const real = await realpath(full);
  if (!contains(root, real)) throw new Error(`models/${dir} leads outside the lab folder`);
  try {
    return { path: real, bytes: await manifestBytes(path.join(root, 'models', `${dir}.manifest.json`), real) };
  } catch (err) {
    throw new Error(`models/${dir}: ${(err as Error).message}`);
  }
}

/** A file inside the lab, by its relative path, resolved and confined to the lab folder. */
async function labFile(root: string, rel: string, what: string): Promise<string> {
  const full = path.join(root, rel);
  if (!(await isFile(full))) throw new Error(`${what} ${rel} is missing`);
  const real = await realpath(full);
  if (!contains(root, real)) throw new Error(`${what} ${rel} leads outside the lab folder`);
  return real;
}

async function inspectManifestLab(root: string, status: VoiceLabStatus, reserved: Set<string>): Promise<void> {
  status.manifest = true;
  let text: string;
  try {
    const file = path.join(root, LAB_MANIFEST);
    if ((await stat(file)).size > MAX_MANIFEST_BYTES) throw new Error('too large');
    text = await readFile(file, 'utf8');
  } catch {
    status.problems.push(`${LAB_MANIFEST} could not be read.`);
    return;
  }
  const parsed = parseLabManifest(text, reserved);
  status.problems.push(...parsed.problems);
  if (!(await isDir(path.join(root, 'models')))) status.problems.push('The models folder is missing.');
  status.valid = parsed.engines.length > 0 && (await isDir(path.join(root, 'models')));
  for (const engine of parsed.engines) {
    const id = engine.info.id;
    status.infos.push(engine.info);
    status.specs.push({ id, folder: root, kind: 'manifest', engine });
    let bytes = 0;
    try {
      if (engine.launch.env) await resolveEnv(root, engine.launch.env);
      await labFile(root, engine.launch.script ?? engine.launch.command!, engine.launch.script ? 'Helper script' : 'Helper program');
      for (const dir of engine.models) bytes += (await modelFolder(root, dir)).bytes;
      status.engines[id] = status.valid ? { available: true, bytes } : { available: false, bytes, problem: 'The folder is not a voice lab folder' };
    } catch (err) {
      status.engines[id] = { available: false, bytes, problem: (err as Error).message };
    }
  }
}

/**
 * Checks one lab folder. A folder with `engines.json` describes its own engines; any other folder
 * must have the built-in lab layout (the lab helper, the environments and each engine's model
 * folder against its manifest). `reserved` holds ids a manifest engine may not take.
 */
export async function inspectVoiceLab(folder: string | null, reserved: Set<string> = new Set()): Promise<VoiceLabStatus> {
  const status: VoiceLabStatus = { folder, valid: false, problems: [], manifest: false, engines: {}, specs: [], infos: [] };
  if (!folder) {
    for (const id of Object.keys(VOICE_LAB_ENGINES)) status.engines[id] = { available: false, bytes: 0, problem: 'No voice lab folder' };
    return status;
  }
  let root: string;
  try {
    root = await realpath(folder);
  } catch {
    status.problems.push('The folder does not exist.');
    return status;
  }
  if (await isFile(path.join(root, LAB_MANIFEST))) {
    await inspectManifestLab(root, status, reserved);
    return status;
  }
  if (!(await isFile(path.join(root, 'helper', 'tts_helper.py')))) status.problems.push('helper/tts_helper.py is missing, so this does not look like the voice lab folder.');
  if (!(await isDir(path.join(root, 'models')))) status.problems.push('The models folder is missing.');
  const envs = new Map<string, string | null>();
  for (const env of new Set(Object.values(VOICE_LAB_ENGINES).map((e) => e.env))) {
    try {
      await resolveEnv(root, env);
      envs.set(env, null);
    } catch (err) {
      envs.set(env, `Python environment env/${env} is missing or broken (${(err as Error).message}).`);
    }
  }
  if (envs.get('notorch')) status.problems.push(envs.get('notorch')!);
  status.valid = status.problems.length === 0;
  for (const [id, layout] of Object.entries(VOICE_LAB_ENGINES)) {
    status.specs.push({ id, folder: root, kind: 'builtin', layout });
    const envProblem = envs.get(layout.env);
    if (!status.valid || envProblem) {
      status.engines[id] = { available: false, bytes: 0, problem: envProblem ?? 'The folder is not a voice lab folder' };
      continue;
    }
    let bytes = 0;
    let problem: string | undefined;
    for (const dir of [layout.dir, ...(layout.extra ?? [])]) {
      try {
        bytes += (await modelFolder(root, dir)).bytes;
      } catch (err) {
        problem = (err as Error).message;
        if (problem.startsWith('Model folder missing')) break;
        bytes = 0;
        break;
      }
    }
    status.engines[id] = problem ? { available: false, bytes, problem } : { available: true, bytes };
  }
  return status;
}

export interface VoiceLabsStatus {
  folders: string[];
  labs: { folder: string; valid: boolean; problems: string[]; manifest: boolean; engines: string[] }[];
  engines: Record<string, VoiceLabEngineStatus & { folder?: string }>;
  infos: EngineInfo[];
}

/**
 * Checks every chosen lab folder. An engine runs from the first folder that has it in working order.
 * A manifest engine whose id an earlier folder already offers is refused with a problem.
 */
export async function inspectVoiceLabs(folders: string[], reserved: Set<string>): Promise<{ status: VoiceLabsStatus; specs: Map<string, LabEngineSpec> }> {
  const status: VoiceLabsStatus = { folders, labs: [], engines: {}, infos: [] };
  const specs = new Map<string, LabEngineSpec>();
  const manifestIds = new Set(reserved);
  if (!folders.length) {
    const none = await inspectVoiceLab(null);
    status.engines = none.engines;
    return { status, specs };
  }
  for (const folder of folders) {
    const lab = await inspectVoiceLab(folder, manifestIds);
    for (const info of lab.infos) {
      manifestIds.add(info.id);
      status.infos.push(info);
    }
    for (const spec of lab.specs) {
      const e = lab.engines[spec.id];
      const have = status.engines[spec.id];
      if (!have || (!have.available && e?.available)) {
        status.engines[spec.id] = { ...e, folder };
        specs.set(spec.id, spec);
      }
    }
    status.labs.push({ folder, valid: lab.valid, problems: lab.problems, manifest: lab.manifest, engines: lab.specs.map((x) => x.id) });
  }
  return { status, specs };
}

const quote = (p: string) => JSON.stringify(p);

/** System folders every macOS program reads: frameworks, libraries, the dyld cache and cryptexes. */
const SYSTEM_READS = ['/System', '/usr/lib', '/usr/share', '/Library/Apple', '/private/var/db/dyld', '/System/Volumes/Preboot/Cryptexes', '/System/Cryptexes', '/private/var/db/timezone'];

export interface VoiceLabProfileInput {
  /** The only programs the helper may run: the interpreter, as started and as resolved. */
  executables: string[];
  /** Folders the helper may read and map code from: the lab, the interpreter and the helper code. */
  readRoots: string[];
  /** The helper's own temp folder, the one place it may write. */
  tmp: string;
  /** Paths as written before symlinks resolve; their folders may be looked up, not read. */
  links: string[];
  /** Profile lines from the allowances a lab manifest asked for (`SANDBOX_ALLOWANCES`). */
  extra?: string[];
  /** Folders the helper may read but not load code from. */
  dataRoots?: string[];
  /** False for a helper that computes on the processor: the GPU clients and the Metal compiler stay out of reach. */
  gpu?: boolean;
}

/**
 * Seatbelt profile for a lab helper. Everything is denied unless listed: no network, no other
 * programs, no Apple events, no writes outside its temp folder and no reads outside the lab, the
 * interpreter, the helper code and system folders. Mach services are limited to the Metal shader
 * compiler, so preferences (cfprefsd), the pasteboard and Launch Services stay out of reach. MLX
 * needs the GPU user clients for its device and shared events.
 */
export function voiceLabProfile(p: VoiceLabProfileInput): string {
  const subpaths = (dirs: string[]) => dirs.map((d) => `(subpath ${quote(d)})`).join(' ');
  const dataRoots = p.dataRoots ?? [];
  const ancestors = [...p.readRoots, ...dataRoots, p.tmp, ...p.links].map((d) => `(path-ancestors ${quote(d)})`).join(' ');
  const devices = ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/private/etc/localtime'].map((d) => `(literal ${quote(d)})`).join(' ');
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec ${p.executables.map((e) => `(literal ${quote(e)})`).join(' ')})`,
    '(allow signal (target self))',
    '(allow sysctl-read)',
    `(allow file-read-metadata ${ancestors})`,
    `(allow file-read* (literal "/") ${devices} (subpath "/dev/fd") ${subpaths([...SYSTEM_READS, ...p.readRoots, ...dataRoots, p.tmp])})`,
    `(allow file-map-executable ${subpaths([...SYSTEM_READS, ...p.readRoots])})`,
    `(allow file-write* (subpath ${quote(p.tmp)}) (literal "/dev/null"))`,
    '(allow file-ioctl (literal "/dev/null"))',
    ...(p.gpu === false ? [] : [
      '(allow iokit-open (iokit-user-client-class "AGXDeviceUserClient" "IOSurfaceRootUserClient"))',
      '(allow mach-lookup (global-name "com.apple.MTLCompilerService"))',
    ]),
    ...(p.extra ?? []),
    '(deny network*)',
  ].join('\n');
}

export interface VoiceLabHostOptions extends HostOptions {
  /** The folder holding tessera_voice_helper.py, which runs the built-in lab engines. */
  helperDir: string;
  /** Vault folders, which the helper must never read. */
  vaults?: string[];
  /** Tests only, see `voiceLabTestRuntime`: one more program the helper may run, with its install folder. */
  testRuntime?: string;
  /**
   * Model folders outside the lab, in the order of the engine's own: the files the app downloaded
   * for an engine that borrows this lab engine's environment and helper. The lab's models are not read.
   */
  modelDirs?: string[];
  /** The id the helper reports, when the engine that borrows the lab engine has another one. */
  engineId?: string;
}

const PYTHON_ENV = {
  HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
  PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TOKENIZERS_PARALLELISM: 'false',
};

/**
 * Starts the helper for one engine. Each engine gets its own process, so a switch releases all of
 * its memory, which an in-process unload does not reliably do. The helper may read only that
 * engine's model folders, its interpreter and its helper code; nothing else in the lab folder.
 */
export async function createLabHost(spec: LabEngineSpec, opts: VoiceLabHostOptions): Promise<{ host: HelperHost; modelDir: string; dispose(): void }> {
  const root = await realpath(spec.folder);
  const guard = await readGuard(opts.vaults);
  const models = spec.kind === 'builtin' ? [spec.layout.dir, ...(spec.layout.extra ?? [])] : spec.engine.models;
  const modelDirs: string[] = [];
  for (const dir of opts.modelDirs ?? []) {
    if (!(await isDir(dir))) throw new Error('The model files are not downloaded');
    const real = await realpath(dir);
    checkReadRoot(real, guard);
    modelDirs.push(real);
  }
  for (const dir of opts.modelDirs ? [] : models) {
    const full = path.join(root, 'models', dir);
    if (!(await isDir(full))) throw new Error(`Model folder missing: models/${dir}`);
    const real = await realpath(full);
    if (!contains(root, real)) throw new Error(`models/${dir} leads outside the lab folder`);
    checkReadRoot(real, guard);
    modelDirs.push(real);
  }
  const modelDir = modelDirs[0];
  const engineId = opts.engineId ?? spec.id;
  const executables: string[] = [];
  const readRoots: string[] = [...modelDirs];
  const links: string[] = [path.join(root, 'models')];
  let command: string;
  let args: string[];
  let env: Record<string, string> = {};
  let allowances: string[] = [];
  if (spec.kind === 'builtin') {
    const e = await resolveEnv(root, spec.layout.env, guard);
    const helperDir = await realpath(opts.helperDir);
    executables.push(...e.executables);
    readRoots.push(...e.readRoots, helperDir);
    links.push(...e.links);
    command = e.python;
    args = ['-u', path.join(helperDir, 'tessera_voice_helper.py'), '--engine', spec.layout.helperName, '--model-dir', modelDir, '--id', engineId];
    env = PYTHON_ENV;
  } else {
    const { launch } = spec.engine;
    const code = await labFile(root, launch.script ?? launch.command!, launch.script ? 'Helper script' : 'Helper program');
    // The helper's own code: the folder its script or program sits in.
    const codeDir = path.dirname(code);
    if (codeDir === root) throw new Error('A helper must sit in a folder of its own inside the lab folder');
    checkReadRoot(codeDir, guard);
    readRoots.push(codeDir);
    links.push(path.join(root, launch.script ?? launch.command!));
    if (launch.env) {
      const e = await resolveEnv(root, launch.env, guard);
      executables.push(...e.executables);
      readRoots.push(...e.readRoots);
      links.push(...e.links);
      command = e.python;
      args = ['-u', code];
      env = PYTHON_ENV;
    } else {
      executables.push(path.join(root, launch.command!), code);
      command = code;
      args = [];
    }
    args.push(...launch.args, '--model-dir', modelDir, '--id', engineId);
    allowances = spec.engine.sandbox.flatMap((a) => SANDBOX_ALLOWANCES[a] ?? []);
  }
  if (opts.testRuntime) {
    const runtime = await realpath(opts.testRuntime);
    executables.push(runtime);
    readRoots.push(path.dirname(path.dirname(runtime)));
  }
  const tmp = await realpath(mkdtempSync(path.join(os.tmpdir(), 'tessera-voice-')));
  const profile = voiceLabProfile({ executables: [...new Set(executables)], readRoots: [...new Set(readRoots)], tmp, links: [...new Set(links)], extra: allowances });
  const host = new HelperHost({
    engineId,
    command,
    args,
    cwd: tmp,
    env: { HOME: tmp, TMPDIR: tmp, HF_HOME: path.join(tmp, 'hf'), XDG_CACHE_HOME: path.join(tmp, 'cache'), ...env },
  }, { ...opts, sandboxProfile: profile, startTimeoutMs: opts.startTimeoutMs ?? 30_000 });
  return { host, modelDir, dispose: () => rmSync(tmp, { recursive: true, force: true }) };
}

/**
 * The lab engine whose environment and helper can run a downloaded engine's files: the first of
 * `ids` that a chosen folder offers with a working environment and helper. Its own model folders
 * need not be present, because the downloaded ones take their place.
 */
export async function labRuntime(specs: ReadonlyMap<string, LabEngineSpec>, ids: readonly string[]): Promise<LabEngineSpec | null> {
  for (const id of ids) {
    const spec = specs.get(id);
    if (!spec) continue;
    try {
      const root = await realpath(spec.folder);
      if (spec.kind === 'builtin') {
        await resolveEnv(root, spec.layout.env);
      } else {
        const { launch } = spec.engine;
        if (launch.env) await resolveEnv(root, launch.env);
        await labFile(root, launch.script ?? launch.command!, 'Helper');
      }
      return spec;
    } catch {
      // This folder cannot run it; a later id may.
    }
  }
  return null;
}

/** Starts a built-in lab engine, or the recognition checker, from a lab folder with the built-in layout. */
export async function createVoiceLabHost(folder: string, engineId: string, opts: VoiceLabHostOptions): Promise<{ host: HelperHost; modelDir: string; dispose(): void }> {
  const layout = engineId === VOICE_LAB_CHECKER_ID ? VOICE_LAB_CHECKER : VOICE_LAB_ENGINES[engineId];
  if (!layout) throw new Error('Not a voice lab engine');
  return createLabHost({ id: engineId, folder, kind: 'builtin', layout }, opts);
}

/** Where the chosen folders are kept: the app's data folder, never the vault. */
export class VoiceLabStore {
  constructor(private readonly file: string) {}

  /** The chosen folders. Reads the one-folder file of earlier versions too. */
  async folders(): Promise<string[]> {
    try {
      const v = JSON.parse(await readFile(this.file, 'utf8')) as { folder?: unknown; folders?: unknown };
      const list = Array.isArray(v.folders) ? v.folders : [v.folder];
      return [...new Set(list.filter((f): f is string => typeof f === 'string' && path.isAbsolute(f)))].slice(0, 8);
    } catch {
      return [];
    }
  }

  async setFolders(folders: string[]): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify({ folders }, null, 2));
  }
}

/**
 * The GPU half of the measurement load: `gpu_load.py` from the app's helper folder, run by a built-in
 * lab's MLX environment under the same sandbox as a helper. Null when no such environment exists.
 */
export async function gpuLoadCommand(folder: string, opts: VoiceLabHostOptions): Promise<{ command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; dispose(): void } | null> {
  const root = await realpath(folder);
  const guard = await readGuard(opts.vaults);
  const e = await resolveEnv(root, 'mlx', guard).catch(() => null);
  if (!e) return null;
  const helperDir = await realpath(opts.helperDir);
  const tmp = await realpath(mkdtempSync(path.join(os.tmpdir(), 'tessera-voice-')));
  const profile = voiceLabProfile({ executables: e.executables, readRoots: [...e.readRoots, helperDir], tmp, links: e.links });
  const boxed = sandboxedCommand(e.python, ['-u', path.join(helperDir, 'gpu_load.py')], process.platform, profile);
  return { ...boxed, cwd: tmp, env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, ...PYTHON_ENV }, dispose: () => rmSync(tmp, { recursive: true, force: true }) };
}
