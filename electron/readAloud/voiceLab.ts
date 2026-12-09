import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HelperHost } from './helperHost';
import type { HostOptions } from './host';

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
  /** True when the folder has the lab's layout. Engines may still be missing. */
  valid: boolean;
  problems: string[];
  engines: Record<string, VoiceLabEngineStatus>;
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
    if (contains(dir, vault) || contains(vault, dir)) throw new Error(`${dir} is or holds a vault, so the helper may not read it`);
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

/** Checks the folder's layout: the lab helper, the environments and each engine's model folder against its manifest. */
export async function inspectVoiceLab(folder: string | null): Promise<VoiceLabStatus> {
  const status: VoiceLabStatus = { folder, valid: false, problems: [], engines: {} };
  for (const id of Object.keys(VOICE_LAB_ENGINES)) status.engines[id] = { available: false, bytes: 0, problem: 'No voice lab folder' };
  if (!folder) return status;
  let root: string;
  try {
    root = await realpath(folder);
  } catch {
    status.problems.push('The folder does not exist.');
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
    const envProblem = envs.get(layout.env);
    if (!status.valid || envProblem) {
      status.engines[id] = { available: false, bytes: 0, problem: envProblem ?? 'The folder is not a voice lab folder' };
      continue;
    }
    let bytes = 0;
    let problem: string | undefined;
    for (const dir of [layout.dir, ...(layout.extra ?? [])]) {
      const full = path.join(root, 'models', dir);
      if (!(await isDir(full))) {
        problem = `Model folder missing: models/${dir}`;
        break;
      }
      try {
        bytes += await manifestBytes(path.join(root, 'models', `${dir}.manifest.json`), full);
      } catch (err) {
        problem = `models/${dir}: ${(err as Error).message}`;
        break;
      }
    }
    status.engines[id] = problem ? { available: false, bytes, problem } : { available: true, bytes };
  }
  return status;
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
  const ancestors = [...p.readRoots, p.tmp, ...p.links].map((d) => `(path-ancestors ${quote(d)})`).join(' ');
  const devices = ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/private/etc/localtime'].map((d) => `(literal ${quote(d)})`).join(' ');
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec ${p.executables.map((e) => `(literal ${quote(e)})`).join(' ')})`,
    '(allow signal (target self))',
    '(allow sysctl-read)',
    `(allow file-read-metadata ${ancestors})`,
    `(allow file-read* (literal "/") ${devices} (subpath "/dev/fd") ${subpaths([...SYSTEM_READS, ...p.readRoots, p.tmp])})`,
    `(allow file-map-executable ${subpaths([...SYSTEM_READS, ...p.readRoots])})`,
    `(allow file-write* (subpath ${quote(p.tmp)}) (literal "/dev/null"))`,
    '(allow file-ioctl (literal "/dev/null"))',
    '(allow iokit-open (iokit-user-client-class "AGXDeviceUserClient" "IOSurfaceRootUserClient"))',
    '(allow mach-lookup (global-name "com.apple.MTLCompilerService"))',
    '(deny network*)',
  ].join('\n');
}

export interface VoiceLabHostOptions extends HostOptions {
  /** The folder holding tessera_voice_helper.py. */
  helperDir: string;
  /** Vault folders, which the helper must never read. */
  vaults?: string[];
  /** Tests only, see `voiceLabTestRuntime`: one more program the helper may run, with its install folder. */
  testRuntime?: string;
}

/**
 * Starts the helper for one engine. Each engine gets its own process, so a switch releases all of
 * its memory, which an in-process unload does not reliably do.
 */
export async function createVoiceLabHost(folder: string, engineId: string, opts: VoiceLabHostOptions): Promise<{ host: HelperHost; modelDir: string; dispose(): void }> {
  const layout = engineId === VOICE_LAB_CHECKER_ID ? VOICE_LAB_CHECKER : VOICE_LAB_ENGINES[engineId];
  if (!layout) throw new Error('Not a voice lab engine');
  const root = await realpath(folder);
  const modelDir = path.join(root, 'models', layout.dir);
  if (!(await isDir(modelDir))) throw new Error(`Model folder missing: models/${layout.dir}`);
  const guard = await readGuard(opts.vaults);
  checkReadRoot(root, guard);
  const env = await resolveEnv(root, layout.env, guard);
  const helperDir = await realpath(opts.helperDir);
  const executables = [...env.executables];
  const readRoots = [root, ...env.readRoots, helperDir];
  if (opts.testRuntime) {
    const runtime = await realpath(opts.testRuntime);
    executables.push(runtime);
    readRoots.push(path.dirname(path.dirname(runtime)));
  }
  const tmp = await realpath(mkdtempSync(path.join(os.tmpdir(), 'tessera-voice-')));
  const profile = voiceLabProfile({ executables, readRoots, tmp, links: env.links });
  const host = new HelperHost({
    engineId,
    command: env.python,
    args: ['-u', path.join(helperDir, 'tessera_voice_helper.py'), '--engine', layout.helperName, '--model-dir', modelDir, '--id', engineId],
    cwd: tmp,
    env: {
      HOME: tmp, TMPDIR: tmp, HF_HOME: path.join(tmp, 'hf'), XDG_CACHE_HOME: path.join(tmp, 'cache'),
      HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
      PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', TOKENIZERS_PARALLELISM: 'false',
    },
  }, { ...opts, sandboxProfile: profile, startTimeoutMs: opts.startTimeoutMs ?? 30_000 });
  return { host, modelDir, dispose: () => rmSync(tmp, { recursive: true, force: true }) };
}

/** Where the chosen folder is kept: the app's data folder, never the vault. */
export class VoiceLabStore {
  constructor(private readonly file: string) {}

  async folder(): Promise<string | null> {
    try {
      const v = JSON.parse(await readFile(this.file, 'utf8')) as { folder?: unknown };
      return typeof v.folder === 'string' && path.isAbsolute(v.folder) ? v.folder : null;
    } catch {
      return null;
    }
  }

  async setFolder(folder: string | null): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify({ folder }, null, 2));
  }
}
