import type { FileStat, VaultFS } from '@/core/fs/VaultFS';

/** Mount point isomorphic-git sees. Every path it passes starts with this. */
export const GIT_DIR_ROOT = '/vault';

const enc = new TextEncoder();
const dec = new TextDecoder();

export class FsError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

/** The subset of Node's `fs.Stats` isomorphic-git reads. */
export interface ShimStats {
  type: 'file' | 'dir';
  mode: number;
  size: number;
  ino: number;
  dev: number;
  uid: number;
  gid: number;
  mtimeMs: number;
  ctimeMs: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

function toStats(st: FileStat, racy: boolean): ShimStats {
  const dir = st.type === 'folder';
  return {
    type: dir ? 'dir' : 'file',
    mode: dir ? 0o40000 : 0o100644,
    size: dir ? 0 : st.size,
    ino: 0,
    dev: 0,
    uid: 0,
    gid: 0,
    mtimeMs: st.mtime,
    // A racy file reports an impossible ctime, so its stats never match the index and it is re-hashed.
    ctimeMs: racy ? 0 : st.mtime,
    isFile: () => !dir,
    isDirectory: () => dir,
    isSymbolicLink: () => false,
  };
}

const MISSING = /ENOENT|not exist|no such|not found|NotFoundError|couldn.t be opened|OS-PLUG-FILE-0008/i;

function baseName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

function parentOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export interface ShimCounters {
  list: number;
  stat: number;
  read: number;
  /** Reads of working-tree files (outside .git): each is a file being hashed. */
  workRead: number;
  write: number;
}

/**
 * A Node-style promise `fs` for isomorphic-git on top of a VaultFS. The `.git` folder lives inside
 * the vault, reached by explicit path (VaultFS.list and stat see dot folders).
 *
 * During a scan (`beginScan`..`endScan`) folder listings and their child stats are cached, so the
 * working-tree walk costs one VaultFS.list call per folder instead of one stat per file, and the
 * `.gitignore` files isomorphic-git re-reads for every untracked file are read once.
 */
export class VaultGitFs {
  readonly promises: {
    readFile(path: string, opts?: unknown): Promise<string | Uint8Array>;
    writeFile(path: string, data: string | Uint8Array, opts?: unknown): Promise<void>;
    unlink(path: string): Promise<void>;
    readdir(path: string): Promise<string[]>;
    mkdir(path: string): Promise<void>;
    rmdir(path: string): Promise<void>;
    stat(path: string): Promise<ShimStats>;
    lstat(path: string): Promise<ShimStats>;
    readlink(path: string): Promise<string>;
    symlink(target: string, path: string): Promise<void>;
    chmod(path: string): Promise<void>;
  };
  readonly counters: ShimCounters = { list: 0, stat: 0, read: 0, workRead: 0, write: 0 };
  private scanning = false;
  private dirs = new Map<string, Map<string, FileStat>>();
  private texts = new Map<string, string | null>();
  private racyCutoff = Infinity;
  /**
   * Objects known to be in the object store already (in a pack from a fetch). `git.add` writes every
   * blob as a loose object; for these that would duplicate the pack, so the write is skipped.
   */
  readonly knownObjects = new Set<string>();

  constructor(readonly vfs: VaultFS) {
    // Arrow functions with one declared parameter for rmdir: isomorphic-git treats a two-parameter
    // rmdir as a recursive rm, and VaultFS.remove is recursive.
    this.promises = {
      readFile: (p, o) => this.readFile(p, o),
      writeFile: (p, d) => this.writeFile(p, d),
      unlink: (p) => this.unlink(p),
      readdir: (p) => this.readdir(p),
      mkdir: (p) => this.mkdir(p),
      rmdir: (p) => this.rmdir(p),
      stat: (p) => this.stat(p),
      lstat: (p) => this.stat(p),
      readlink: async (p) => {
        throw new FsError('ENOTSUP', `symbolic links are not supported: ${p}`);
      },
      symlink: async (_t, p) => {
        throw new FsError('ENOTSUP', `symbolic links are not supported: ${p}`);
      },
      chmod: async () => {},
    };
  }

  /** Vault-relative path for an isomorphic-git path; refuses anything outside the mount. */
  rel(path: string): string {
    if (path === GIT_DIR_ROOT || path === GIT_DIR_ROOT + '/') return '';
    if (!path.startsWith(GIT_DIR_ROOT + '/')) throw new FsError('EACCES', `outside the vault: ${path}`);
    const segs = path.slice(GIT_DIR_ROOT.length + 1).split('/').filter((s) => s !== '' && s !== '.');
    if (segs.includes('..')) throw new FsError('EACCES', `bad path: ${path}`);
    return segs.join('/');
  }

  /**
   * Starts caching listings and ignore files. Files modified at or after `racyCutoff` (the last
   * index write) are always re-hashed, because a same-size edit within the clock resolution would
   * otherwise look unchanged.
   */
  beginScan(racyCutoff: number): void {
    this.scanning = true;
    this.racyCutoff = racyCutoff;
    this.dirs.clear();
    this.texts.clear();
  }

  endScan(): void {
    this.scanning = false;
    this.racyCutoff = Infinity;
    this.dirs.clear();
    this.texts.clear();
  }

  private isGitInternal(rel: string): boolean {
    return rel === '.git' || rel.startsWith('.git/');
  }

  private invalidate(rel: string): void {
    this.texts.delete(rel);
    this.dirs.delete(rel);
    this.dirs.get(parentOf(rel))?.delete(baseName(rel));
    if (this.dirs.has(parentOf(rel))) this.dirs.delete(parentOf(rel));
  }

  private async rawStat(rel: string): Promise<FileStat | null> {
    if (this.scanning && rel && !this.isGitInternal(rel)) {
      const listing = this.dirs.get(parentOf(rel));
      if (listing) return listing.get(baseName(rel)) ?? null;
    }
    this.counters.stat++;
    return this.vfs.stat(rel);
  }

  async stat(path: string): Promise<ShimStats> {
    const rel = this.rel(path);
    const st = await this.rawStat(rel);
    if (!st) throw new FsError('ENOENT', `no such file or directory, stat '${rel}'`);
    const racy = st.type === 'file' && !this.isGitInternal(rel) && st.mtime >= this.racyCutoff;
    return toStats(st, racy);
  }

  async readdir(path: string): Promise<string[]> {
    const rel = this.rel(path);
    const st = await this.rawStat(rel);
    if (!st) throw new FsError('ENOENT', `no such directory, scandir '${rel}'`);
    if (st.type !== 'folder') throw new FsError('ENOTDIR', `not a directory, scandir '${rel}'`);
    const cached = this.scanning ? this.dirs.get(rel) : undefined;
    if (cached) return [...cached.keys()];
    this.counters.list++;
    const entries = await this.vfs.list(rel);
    const map = new Map<string, FileStat>();
    for (const e of entries) map.set(baseName(e.path), e.stat);
    if (this.scanning && !this.isGitInternal(rel)) this.dirs.set(rel, map);
    return [...map.keys()];
  }

  private cacheableText(rel: string): boolean {
    return baseName(rel) === '.gitignore' || rel === '.git/info/exclude' || rel === '.git/config';
  }

  async readFile(path: string, opts?: unknown): Promise<string | Uint8Array> {
    const rel = this.rel(path);
    const encoding = typeof opts === 'string' ? opts : (opts as { encoding?: string } | undefined)?.encoding;
    const wantText = encoding === 'utf8' || encoding === 'utf-8';
    if (this.scanning && this.cacheableText(rel)) {
      if (!this.texts.has(rel)) {
        const st = await this.rawStat(rel);
        this.texts.set(rel, st?.type === 'file' ? await this.readBytes(rel).then((b) => dec.decode(b)) : null);
      }
      const t = this.texts.get(rel);
      if (t === null || t === undefined) throw new FsError('ENOENT', `no such file, open '${rel}'`);
      return wantText ? t : enc.encode(t);
    }
    const data = await this.readBytes(rel);
    return wantText ? dec.decode(data) : data;
  }

  private async readBytes(rel: string): Promise<Uint8Array> {
    this.counters.read++;
    if (!this.isGitInternal(rel)) this.counters.workRead++;
    try {
      return await this.vfs.readBinary(rel);
    } catch (e) {
      throw await this.classify(e, rel);
    }
  }

  /** IPC and plugin errors lose their `code`; recover it from a follow-up stat or the message. */
  private async classify(e: unknown, rel: string): Promise<Error> {
    if (e instanceof FsError) return e;
    const st = await this.vfs.stat(rel).catch(() => null);
    if (!st) return new FsError('ENOENT', rel);
    if (st.type === 'folder') return new FsError('EISDIR', rel);
    const msg = String((e as Error)?.message ?? e);
    if (MISSING.test(msg)) return new FsError('ENOENT', rel);
    return e instanceof Error ? e : new Error(msg);
  }

  async writeFile(path: string, data: string | Uint8Array): Promise<void> {
    const rel = this.rel(path);
    if (!rel) throw new FsError('EISDIR', 'vault root');
    this.invalidate(rel);
    this.counters.write++;
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    // Loose objects are immutable: writing under a temp name and renaming means a killed write never
    // leaves a truncated object behind. Adapters without atomic writes get the same treatment for refs
    // and the index, at the cost of a moment where the file is missing (recovered from the journal).
    const atomicAdapter = this.vfs.kind === 'electron' || this.vfs.kind === 'memory';
    const loose = /^\.git\/objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(rel);
    if (loose && this.knownObjects.has(loose[1] + loose[2])) return;
    const isObject = !!loose || /^\.git\/objects\/pack\//.test(rel);
    if (rel.startsWith('.git/') && (isObject || !atomicAdapter)) {
      const tmp = `${rel}.sync-tmp-${Math.random().toString(36).slice(2, 10)}`;
      await this.vfs.writeBinary(tmp, bytes);
      if (await this.vfs.stat(rel)) await this.vfs.remove(rel);
      await this.vfs.rename(tmp, rel);
      return;
    }
    await this.vfs.writeBinary(rel, bytes);
  }

  async unlink(path: string): Promise<void> {
    const rel = this.rel(path);
    const st = await this.vfs.stat(rel);
    if (!st) throw new FsError('ENOENT', `no such file, unlink '${rel}'`);
    if (st.type === 'folder') throw new FsError('EISDIR', `is a directory, unlink '${rel}'`);
    this.invalidate(rel);
    await this.vfs.remove(rel);
  }

  async mkdir(path: string): Promise<void> {
    const rel = this.rel(path);
    if (!rel) return;
    const st = await this.vfs.stat(rel);
    if (st?.type === 'folder') throw new FsError('EEXIST', `file already exists, mkdir '${rel}'`);
    if (st) throw new FsError('ENOTDIR', `a file is in the way, mkdir '${rel}'`);
    this.invalidate(rel);
    await this.vfs.mkdir(rel);
  }

  async rmdir(path: string): Promise<void> {
    const rel = this.rel(path);
    if (!rel) throw new FsError('EBUSY', 'cannot remove the vault root');
    const st = await this.vfs.stat(rel);
    if (!st) throw new FsError('ENOENT', `no such directory, rmdir '${rel}'`);
    if (st.type !== 'folder') throw new FsError('ENOTDIR', `not a directory, rmdir '${rel}'`);
    if ((await this.vfs.list(rel)).length) throw new FsError('ENOTEMPTY', `directory not empty, rmdir '${rel}'`);
    this.invalidate(rel);
    await this.vfs.remove(rel);
  }
}
