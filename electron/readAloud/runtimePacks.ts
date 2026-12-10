import { randomUUID } from 'node:crypto';
import { constants, mkdtempSync, rmSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unpackTarGz, unpackZip } from './archives';
import { ModelDownloads } from './downloads';
import { HelperHost } from './helperHost';
import type { HostOptions } from './host';
import { checkReadRoot, readGuard, voiceLabProfile } from './voiceLab';

/**
 * Runtime packs: the Python a downloaded engine runs with, fetched when the user asks. A pack is a
 * list of parts, each one pinned archive: a relocatable CPython build or a wheel. Every part is
 * unpacked into its own folder under `read-aloud/runtime/parts/`, so engines that need the same
 * interpreter or wheel share one copy. Nothing from an archive is run while it is installed: no
 * pip, no build step, no script. See docs/READ_ALOUD.md, "Runtime packs".
 */

export interface RuntimePart {
  /** Name and version as the maker publishes them. */
  name: string;
  version: string;
  kind: 'python' | 'wheel';
  url: string;
  /** Size of the archive. */
  bytes: number;
  sha256: string;
  /** Files and bytes after unpacking; the unpacker refuses an archive that holds more. */
  files: number;
  unpackedBytes: number;
  /** License of the part, with what it bundles when that differs. */
  license: string;
}

export interface EngineRuntime {
  /** Mac processor types the pack runs on. */
  arch: string[];
  /** Lowest macOS version, by its major number, that the pack's binaries load on. */
  minMacOS: number;
  /** Part ids: the interpreter, then the wheels. */
  python: string;
  wheels: string[];
  /** Name of the engine's adapter in the helper that ships with the app. */
  helperEngine: string;
  /** License and use notes the download dialog shows in full. */
  notices: string[];
}

export interface PartStatus {
  id: string;
  name: string;
  version: string;
  license: string;
  url: string;
  bytes: number;
  unpackedBytes: number;
  installed: boolean;
}

export interface RuntimeStatus {
  parts: PartStatus[];
  complete: boolean;
  /** Archive bytes still to fetch. */
  missingBytes: number;
  /** Archive bytes on disk of parts that are not unpacked yet, whole or partial. */
  pendingBytes: number;
}

const PART_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MARKER = 'part.json';
const CONTENT = 'content';
/** The interpreter inside the CPython archive. */
const PYTHON_BIN = ['python', 'bin', 'python3.12'];

/**
 * Left out of the CPython archive: pip and the bundled pip wheel, so nothing on disk can install
 * packages, and the Tk, IDLE, header and manual files no engine reads.
 */
const PYTHON_SKIP = /^python\/(bin\/(pip|idle|2to3|pydoc)|include\/|share\/|lib\/(tcl|tk|itcl|thread|libtcl|pkgconfig)|lib\/python3\.\d+\/(site-packages|ensurepip|idlelib|tkinter|turtledemo|lib2to3)\/|lib\/python3\.\d+\/lib-dynload\/_tkinter)/;

/** A wheel's `.data` folder holds scripts and headers for an installer to place; none is needed. */
function wheelSkip(name: string): boolean {
  const m = /^[^/]+\.data\/([^/]+)\//.exec(name);
  if (!m) return false;
  if (m[1] === 'purelib' || m[1] === 'platlib') throw new Error(`Unsupported wheel layout: ${name}`);
  return true;
}

/** The local file name of a part's archive: the last part of its URL, with other characters replaced. */
function archiveName(part: RuntimePart): string {
  const last = decodeURIComponent(new URL(part.url).pathname.split('/').pop() ?? '');
  return last.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9_]+/, '').slice(-120) || 'archive';
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

export interface RuntimePackPaths {
  /** The interpreter, a real file inside its part folder. */
  python: string;
  /** Wheel folders, to put on `sys.path` in this order. */
  sitePaths: string[];
  /** Every folder the helper reads from the pack: the interpreter's and the wheels'. */
  readRoots: string[];
}

export class RuntimePacks {
  private readonly root: string;
  private readonly partsDir: string;
  private readonly archives: ModelDownloads;
  private readonly installs = new Map<string, Promise<void>>();

  constructor(private readonly opts: {
    /** `read-aloud/runtime` in the app's data folder. */
    root: string;
    parts: Record<string, RuntimePart>;
    engines: Record<string, EngineRuntime>;
    allowHttpLoopback?: boolean;
  }) {
    this.root = path.resolve(opts.root);
    this.partsDir = path.join(this.root, 'parts');
    this.archives = new ModelDownloads({
      root: path.join(this.root, 'archives'),
      files: (id) => {
        const part = this.part(id);
        return part ? [{ name: archiveName(part), url: part.url, bytes: part.bytes, sha256: part.sha256 }] : undefined;
      },
      allowHttpLoopback: opts.allowHttpLoopback,
    });
  }

  engine(engineId: string): EngineRuntime | undefined {
    return Object.hasOwn(this.opts.engines, engineId) ? this.opts.engines[engineId] : undefined;
  }

  private part(id: string): RuntimePart | undefined {
    return PART_ID.test(id) && Object.hasOwn(this.opts.parts, id) ? this.opts.parts[id] : undefined;
  }

  /** The part ids of an engine's pack: the interpreter first. */
  partIds(engineId: string): string[] {
    const engine = this.engine(engineId);
    if (!engine) throw new Error(`No runtime pack for ${engineId}`);
    const ids = [engine.python, ...engine.wheels];
    for (const id of ids) if (!this.part(id)) throw new Error(`Unknown runtime part: ${id}`);
    if (this.part(engine.python)!.kind !== 'python' || engine.wheels.some((id) => this.part(id)!.kind !== 'wheel')) throw new Error(`Invalid runtime pack for ${engineId}`);
    return [...new Set(ids)];
  }

  private partDir(id: string): string {
    return path.join(this.partsDir, id);
  }

  /** True when the part is unpacked from the archive the catalog pins. */
  private async installed(id: string): Promise<boolean> {
    const part = this.part(id)!;
    const dir = this.partDir(id);
    try {
      // A link in place of the folder is not an installed part: the helper would read through it.
      if (!(await lstat(dir)).isDirectory() || !(await lstat(path.join(dir, CONTENT))).isDirectory()) return false;
      const handle = await open(path.join(dir, MARKER), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const marker = JSON.parse(await handle.readFile('utf8')) as { sha256?: unknown };
        return marker.sha256 === part.sha256;
      } finally {
        await handle.close();
      }
    } catch (err) {
      if (isMissing(err) || err instanceof SyntaxError) return false;
      throw err;
    }
  }

  async status(engineId: string): Promise<RuntimeStatus> {
    const parts: PartStatus[] = [];
    let missingBytes = 0;
    let pendingBytes = 0;
    for (const id of this.partIds(engineId)) {
      const part = this.part(id)!;
      const installed = await this.installed(id);
      if (!installed) {
        const archive = await this.archives.status(id).catch(() => null);
        const have = archive ? archive.presentBytes + archive.files.reduce((n, f) => n + Math.min(f.partialBytes, f.bytes), 0) : 0;
        pendingBytes += have;
        missingBytes += part.bytes - (archive?.presentBytes ?? 0);
      }
      parts.push({ id, name: part.name, version: part.version, license: part.license, url: part.url, bytes: part.bytes, unpackedBytes: part.unpackedBytes, installed });
    }
    return { parts, complete: parts.every((p) => p.installed), missingBytes, pendingBytes };
  }

  /**
   * Fetches and unpacks the parts of an engine's pack that are not installed. `onProgress` gets the
   * archive bytes received so far out of the bytes that were missing when the call started.
   */
  async install(engineId: string, onProgress: (received: number, total: number, file: string) => void, signal?: AbortSignal): Promise<void> {
    const ids = this.partIds(engineId);
    const todo: string[] = [];
    for (const id of ids) if (!(await this.installed(id))) todo.push(id);
    const total = todo.reduce((n, id) => n + this.part(id)!.bytes, 0);
    let done = 0;
    for (const id of todo) {
      const part = this.part(id)!;
      const base = done;
      await this.installPart(id, (received) => onProgress(base + received, total, `${part.name} ${part.version}`), signal);
      done += part.bytes;
      onProgress(done, total, `${part.name} ${part.version}`);
    }
  }

  /** One install per part at a time: two engines may ask for the same wheel at once. */
  private installPart(id: string, onBytes: (received: number) => void, signal?: AbortSignal): Promise<void> {
    const running = this.installs.get(id);
    const next = (running ? running.catch(() => {}) : Promise.resolve())
      .then(() => this.runInstall(id, onBytes, signal))
      .finally(() => { if (this.installs.get(id) === next) this.installs.delete(id); });
    this.installs.set(id, next);
    return next;
  }

  private async runInstall(id: string, onBytes: (received: number) => void, signal?: AbortSignal): Promise<void> {
    if (await this.installed(id)) return;
    const part = this.part(id)!;
    await this.archives.download(id, (p) => onBytes(p.overallReceived), signal);
    const archive = path.join(this.archives.dir(id), archiveName(part));
    await mkdir(this.partsDir, { recursive: true });
    const temp = path.join(this.partsDir, `.tmp-${id}-${randomUUID()}`);
    try {
      await mkdir(temp);
      const limits = { maxFiles: part.files, maxBytes: part.unpackedBytes, sha256: part.sha256, signal };
      const result = part.kind === 'python'
        ? await unpackTarGz(archive, path.join(temp, CONTENT), { ...limits, skip: (name) => PYTHON_SKIP.test(name) })
        : await unpackZip(archive, path.join(temp, CONTENT), { ...limits, skip: wheelSkip });
      if (part.kind === 'python' && !(await lstat(path.join(temp, CONTENT, ...PYTHON_BIN)).then((s) => s.isFile(), () => false))) throw new Error('The Python archive holds no interpreter');
      // Written last: a folder without it was not unpacked to the end.
      await writeFile(path.join(temp, MARKER), JSON.stringify({ id, sha256: part.sha256, files: result.files, bytes: result.bytes }), { flag: 'wx', mode: 0o600 });
      await rm(this.partDir(id), { recursive: true, force: true });
      await rename(temp, this.partDir(id));
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    await this.archives.remove(id);
  }

  /**
   * Where an installed pack lies, for starting the helper. Throws when a part is missing. The paths
   * are real paths, checked to lie inside the runtime folder.
   */
  async paths(engineId: string): Promise<RuntimePackPaths> {
    const engine = this.engine(engineId);
    if (!engine) throw new Error(`No runtime pack for ${engineId}`);
    const ids = this.partIds(engineId);
    // `runtime` and `parts` must be real folders: a link there would move every read root elsewhere.
    const parent = await realpath(path.dirname(this.root)).catch(() => path.dirname(this.root));
    const inside = path.join(parent, path.basename(this.root), 'parts') + path.sep;
    const roots = new Map<string, string>();
    for (const id of ids) {
      if (!(await this.installed(id))) throw new Error('The runtime is not downloaded');
      const real = await realpath(path.join(this.partDir(id), CONTENT));
      if (!real.startsWith(inside)) throw new Error('Invalid runtime folder');
      roots.set(id, real);
    }
    const python = path.join(roots.get(engine.python)!, ...PYTHON_BIN);
    if ((await realpath(python)) !== python) throw new Error('Invalid runtime folder');
    return { python, sitePaths: engine.wheels.map((id) => roots.get(id)!), readRoots: [...roots.values()] };
  }

  /**
   * Removes every part, leftover and archive that none of `engineIds` needs: after an engine is
   * removed, and after an app update pins other versions. Parts being installed are kept.
   */
  async sweep(engineIds: string[]): Promise<void> {
    const keep = new Set<string>(this.installs.keys());
    for (const id of engineIds) if (this.engine(id)) for (const part of this.partIds(id)) keep.add(part);
    for (const dir of [this.partsDir, path.join(this.root, 'archives')]) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        if (isMissing(err)) continue;
        throw err;
      }
      for (const name of names) {
        if (keep.has(name)) continue;
        // A temp folder belongs to an install that is running or died; only a kept part's is spared.
        const owner = /^\.tmp-(.+)-[0-9a-f-]{36}$/.exec(name)?.[1];
        if (owner && keep.has(owner)) continue;
        await rm(path.join(dir, name), { recursive: true, force: true });
      }
    }
  }
}

export interface PackHostOptions extends HostOptions {
  /** The folder holding tessera_voice_helper.py and the engine adapters, which ship with the app. */
  helperDir: string;
  /** Vault folders, which the helper must never read. */
  vaults?: string[];
  engineId: string;
  /** The engine's model folders; the first is the helper's `--model-dir`. */
  modelDirs: string[];
  /** Tests only, see `voiceLabTestRuntime`: one more program the helper may run, with its install folder. */
  testRuntime?: string;
}

/**
 * Starts an engine's helper with its runtime pack, under the same sandbox as a lab helper: no
 * network, no other program than the pack's interpreter, reads limited to the pack, the model
 * folders and the helper code, writes limited to a temp folder of its own. Python runs isolated
 * (`-I`), without `site` (`-S`) and without writing bytecode (`-B`), so no environment variable,
 * user folder or `.pth` file changes what it loads.
 */
export async function createPackHost(runtime: EngineRuntime, pack: RuntimePackPaths, opts: PackHostOptions): Promise<{ host: HelperHost; modelDir: string; dispose(): void }> {
  const guard = await readGuard(opts.vaults);
  const modelDirs: string[] = [];
  for (const dir of opts.modelDirs) {
    const real = await realpath(dir).catch(() => { throw new Error('The model files are not downloaded'); });
    checkReadRoot(real, guard);
    modelDirs.push(real);
  }
  const helperDir = await realpath(opts.helperDir);
  for (const dir of pack.readRoots) checkReadRoot(dir, guard);
  const testRuntime = opts.testRuntime ? await realpath(opts.testRuntime) : undefined;
  const tmp = await realpath(mkdtempSync(path.join(os.tmpdir(), 'tessera-voice-')));
  const profile = voiceLabProfile({
    executables: [pack.python, ...(testRuntime ? [testRuntime] : [])],
    readRoots: [...new Set([...pack.readRoots, helperDir, ...(testRuntime ? [path.dirname(path.dirname(testRuntime))] : [])])],
    // Model folders hold data only, and every pack engine computes on the processor.
    dataRoots: modelDirs,
    gpu: false,
    tmp,
    links: [],
  });
  const args = [
    '-I', '-S', '-B', '-u', path.join(helperDir, 'tessera_voice_helper.py'),
    '--engine', runtime.helperEngine, '--model-dir', modelDirs[0], '--id', opts.engineId,
    ...pack.sitePaths.flatMap((dir) => ['--site', dir]),
  ];
  const host = new HelperHost({
    engineId: opts.engineId,
    command: pack.python,
    args,
    cwd: tmp,
    env: {
      PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, LANG: 'en_US.UTF-8', HF_HOME: path.join(tmp, 'hf'), XDG_CACHE_HOME: path.join(tmp, 'cache'),
      HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', TOKENIZERS_PARALLELISM: 'false',
    },
  }, { ...opts, sandboxProfile: profile, startTimeoutMs: opts.startTimeoutMs ?? 30_000 });
  return { host, modelDir: modelDirs[0], dispose: () => rmSync(tmp, { recursive: true, force: true }) };
}
