import { batch } from 'solid-js';
import { Emitter } from './events';
import { vaultCacheName } from './fs/cacheName';
import type { FileStat, FsEvent, VaultFS, WriteTextOptions } from './fs/VaultFS';
import { basename, dirname, extname, isInside, joinPath, normalizePath, stem } from './path';
import { fsErrorCode } from './remote/fsErrorCode';
import { writeExpect } from './remote/writeExpect';

/** Times `process` on a remote vault reads, transforms and writes again after the server refused a write as changed. */
export const MAX_PROCESS_RETRIES = 3;

export interface VaultEntry {
  /** One-shot cursor offset for a note created from a template, consumed when opened. */
  initialCursor?: number;
  path: string;
  /** File name with extension. */
  name: string;
  /** File name without extension. Equal to `name` for folders. */
  stem: string;
  /** Lowercase extension without the dot. "" for folders. */
  ext: string;
  isFolder: boolean;
  stat: FileStat;
}

export type VaultEvents = {
  /** `external` is true for a file that appeared outside the app (watcher, sync). */
  create: [entry: VaultEntry, external?: boolean];
  modify: [entry: VaultEntry];
  /** `external` is true when the file vanished outside the app (watcher, sync), not through `delete`. */
  delete: [entry: VaultEntry, external?: boolean];
  rename: [entry: VaultEntry, oldPath: string];
  /** Fired once after the initial listing and again after a full reload. */
  loaded: [];
};

export type TrashMode = 'system' | 'vault' | 'permanent';

/**
 * The in-memory file tree of one vault and the only write path to storage.
 * Everything else (metadata cache, search index, UI) observes its events.
 */
export class Vault extends Emitter<VaultEvents> {
  private entries = new Map<string, VaultEntry>();
  private children = new Map<string, Set<string>>();
  /** Lowercase path to the paths that have it, for case-insensitive lookups. */
  private lowerIndex = new Map<string, Set<string>>();
  private folderNames = new Map<string, Set<string>>();
  private stopWatch?: () => void;
  /** Stats of our own recent writes, used to ignore the watcher echo. */
  private ownWrites = new Map<string, number>();
  private guardedDeletes = new Set<string>();
  /**
   * Set by the editor's document registry. True for a path whose open buffer has unsaved edits
   * that outlive an external delete, so views keep their tabs open instead of closing them.
   */
  retainOnExternalDelete?: (path: string) => boolean;

  constructor(readonly fs: VaultFS) {
    super();
  }

  get name(): string {
    return this.fs.name;
  }

  /** Key for per-vault caches in IndexedDB; differs from `name` for remote vaults. */
  get cacheName(): string {
    return vaultCacheName(this.fs);
  }

  async load(): Promise<void> {
    this.entries.clear();
    this.children.clear();
    this.lowerIndex.clear();
    this.folderNames.clear();
    this.children.set('', new Set());
    for (const e of await this.fs.listAll()) this.track(e.path, e.stat);
    this.stopWatch?.();
    this.stopWatch = this.fs.watch?.((events) => this.onFsEvents(events));
    this.emit('loaded');
  }

  dispose(): void {
    this.stopWatch?.();
  }

  private track(path: string, stat: FileStat): VaultEntry {
    const isFolder = stat.type === 'folder';
    const name = basename(path);
    const entry: VaultEntry = { path, name, stem: isFolder ? name : stem(path), ext: isFolder ? '' : extname(path), isFolder, stat };
    this.entries.set(path, entry);
    const lower = path.toLowerCase();
    let same = this.lowerIndex.get(lower);
    if (!same) this.lowerIndex.set(lower, (same = new Set()));
    same.add(path);
    if (isFolder) {
      const key = name.toLowerCase();
      let paths = this.folderNames.get(key);
      if (!paths) this.folderNames.set(key, (paths = new Set()));
      paths.add(path);
    }
    const parent = dirname(path);
    if (parent && !this.entries.has(parent)) this.track(parent, { type: 'folder', size: 0, mtime: stat.mtime, ctime: stat.ctime });
    let set = this.children.get(parent);
    if (!set) this.children.set(parent, (set = new Set()));
    set.add(path);
    if (isFolder && !this.children.has(path)) this.children.set(path, new Set());
    return entry;
  }

  private untrack(path: string): void {
    if (this.entries.get(path)?.isFolder) {
      const key = basename(path).toLowerCase();
      const paths = this.folderNames.get(key);
      paths?.delete(path);
      if (!paths?.size) this.folderNames.delete(key);
    }
    this.entries.delete(path);
    const lower = path.toLowerCase();
    const same = this.lowerIndex.get(lower);
    if (same) {
      same.delete(path);
      if (!same.size) this.lowerIndex.delete(lower);
    }
    this.children.delete(path);
    this.children.get(dirname(path))?.delete(path);
  }

  get(path: string): VaultEntry | undefined {
    return this.entries.get(path);
  }

  exists(path: string): boolean {
    return path === '' || this.entries.has(path);
  }

  foldersNamed(name: string): ReadonlySet<string> | undefined {
    return this.folderNames.get(name.toLowerCase().normalize('NFC'));
  }

  /** Case-insensitive lookup, for link resolution on case-preserving file systems. */
  findCaseInsensitive(path: string): VaultEntry | undefined {
    const direct = this.entries.get(path);
    if (direct) return direct;
    const same = this.lowerIndex.get(path.toLowerCase());
    if (!same) return undefined;
    for (const p of same) return this.entries.get(p);
    return undefined;
  }

  /** The entry at `path` and everything below it, found through the children index. */
  private subtree(path: string): VaultEntry[] {
    const out: VaultEntry[] = [];
    const visit = (p: string) => {
      const e = this.entries.get(p);
      if (!e) return;
      out.push(e);
      if (e.isFolder) for (const c of this.children.get(p) ?? []) visit(c);
    };
    visit(path);
    return out;
  }

  all(): IterableIterator<VaultEntry> {
    return this.entries.values();
  }

  files(): VaultEntry[] {
    const out: VaultEntry[] = [];
    for (const e of this.entries.values()) if (!e.isFolder) out.push(e);
    return out;
  }

  markdownFiles(): VaultEntry[] {
    const out: VaultEntry[] = [];
    for (const e of this.entries.values()) if (!e.isFolder && (e.ext === 'md' || e.ext === 'markdown')) out.push(e);
    return out;
  }

  folders(): VaultEntry[] {
    const out: VaultEntry[] = [];
    for (const e of this.entries.values()) if (e.isFolder) out.push(e);
    return out;
  }

  /** Direct children of a folder ("" is the root), unsorted. */
  childrenOf(folder: string): VaultEntry[] {
    const out: VaultEntry[] = [];
    for (const p of this.children.get(folder) ?? []) {
      const e = this.entries.get(p);
      if (e) out.push(e);
    }
    return out;
  }

  read(path: string): Promise<string> {
    return this.fs.readText(path);
  }

  readBinary(path: string): Promise<Uint8Array> {
    return this.fs.readBinary(path);
  }

  resourceUrl(path: string): Promise<string> {
    return this.fs.resourceUrl(path);
  }

  /**
   * Set by the encryption feature for paths inside a lock: writes there encrypted (and resolves to
   * the entry it wrote), rejects to refuse, or returns or resolves to undefined to let the write through.
   * `restore` moves a file out of the vault trash (`from`) to `path`.
   */
  guard?: (op: 'create' | 'modify' | 'rename' | 'folder' | 'restore', path: string, data?: string | Uint8Array, from?: string) => Promise<VaultEntry | undefined> | undefined;

  /** On a remote vault a text create is exclusive unless `opts.expect` says otherwise: the local index can miss a server file. */
  async create(path: string, data: string | Uint8Array = '', opts?: WriteTextOptions): Promise<VaultEntry> {
    path = normalizePath(path);
    if (this.entries.has(path)) throw new Error(`"${path}" already exists`);
    const g = await this.guard?.('create', path, data);
    if (g) return g;
    if (this.fs.kind === 'remote' && !opts?.expect) opts = { ...opts, expect: { absent: true } };
    const stat = typeof data === 'string' ? await this.fs.writeText(path, data, opts) : await this.fs.writeBinary(path, data);
    return this.applyWrite(path, stat);
  }

  /** Overwrites a file, creating it when missing. `opts` applies to text only. */
  async modify(path: string, data: string | Uint8Array, opts?: WriteTextOptions): Promise<VaultEntry> {
    path = normalizePath(path);
    const g = await this.guard?.('modify', path, data);
    if (g) return g;
    const stat = typeof data === 'string' ? await this.fs.writeText(path, data, opts) : await this.fs.writeBinary(path, data);
    return this.applyWrite(path, stat);
  }

  /**
   * Atomic read-modify-write of a text file. On a remote vault the write expects the text just read,
   * and a server change in between runs `fn` again on the new text (at most `MAX_PROCESS_RETRIES`
   * times), so `fn` must derive its result from its argument. It does not go through an open editor.
   */
  async process(path: string, fn: (text: string) => string): Promise<string> {
    if (this.fs.kind !== 'remote') {
      const next = fn(await this.read(path));
      await this.modify(path, next);
      return next;
    }
    for (let retry = 0; ; retry++) {
      const text = await this.read(path);
      const next = fn(text);
      try {
        await this.modify(path, next, { expect: await writeExpect(text) });
        return next;
      } catch (err) {
        if (fsErrorCode(err) !== 'ECONFLICT' || retry >= MAX_PROCESS_RETRIES) throw err;
      }
    }
  }

  private applyWrite(path: string, stat: FileStat): VaultEntry {
    this.ownWrites.set(path, stat.mtime);
    const existing = this.entries.get(path);
    if (existing) {
      existing.stat = stat;
      this.emit('modify', existing);
      return existing;
    }
    const missingParents: string[] = [];
    for (let p = dirname(path); p && !this.entries.has(p); p = dirname(p)) missingParents.unshift(p);
    const entry = this.track(path, stat);
    for (const p of missingParents) this.emit('create', this.entries.get(p)!);
    this.emit('create', entry);
    return entry;
  }

  async createFolder(path: string): Promise<VaultEntry> {
    path = normalizePath(path);
    const existing = this.entries.get(path);
    if (existing) return existing;
    const g = await this.guard?.('folder', path);
    if (g) return g;
    await this.fs.mkdir(path);
    const now = Date.now();
    return this.applyWrite(path, { type: 'folder', size: 0, mtime: now, ctime: now });
  }

  /** Moves or renames a file or folder. Does not rewrite links; see FileManager for that. */
  async rename(path: string, newPath: string): Promise<VaultEntry> {
    path = normalizePath(path);
    newPath = normalizePath(newPath);
    const entry = this.entries.get(path);
    if (!entry) throw new Error(`"${path}" does not exist`);
    if (path === newPath) return entry;
    const g = await this.guard?.('rename', newPath, undefined, path);
    if (g) return g;
    const caseOnly = path.toLowerCase() === newPath.toLowerCase();
    if (this.entries.has(newPath) && !caseOnly) throw new Error(`"${newPath}" already exists`);
    if (entry.isFolder && isInside(newPath, path)) throw new Error('Cannot move a folder into itself');
    const parent = dirname(newPath);
    if (parent && !this.entries.has(parent)) await this.createFolder(parent);
    if (caseOnly) {
      const tmp = `${path}.tessera-rename-${Date.now()}`;
      await this.fs.rename(path, tmp);
      await this.fs.rename(tmp, newPath);
    } else {
      await this.fs.rename(path, newPath);
    }
    const moved = this.subtree(path).sort((a, b) => a.path.length - b.path.length);
    for (const e of moved) this.untrack(e.path);
    const renamed: [VaultEntry, string][] = [];
    for (const e of moved) {
      const old = e.path;
      const next = this.track(newPath + old.slice(path.length), e.stat);
      renamed.push([next, old]);
    }
    // Document registries must move before reactive tabs acquire the destination document.
    batch(() => { for (const [e, old] of renamed) this.emit('rename', e, old); });
    return this.entries.get(newPath)!;
  }

  /** Returns a recovery path for vault trash; system trash and permanent deletion return null. */
  async delete(path: string, mode: TrashMode = 'system'): Promise<string | null> {
    const entry = this.entries.get(path);
    if (!entry) return null;
    let recovery: string | null = null;
    if (mode === 'system' && this.fs.systemTrash) {
      await this.fs.systemTrash(path);
    } else if (mode === 'permanent') {
      await this.fs.remove(path);
    } else {
      let dest = joinPath('.trash', entry.name);
      for (let i = 2; await this.fs.stat(dest); i++) dest = joinPath('.trash', entry.isFolder ? `${entry.name} ${i}` : `${entry.stem} ${i}.${entry.ext}`);
      await this.fs.mkdir('.trash');
      await this.fs.rename(path, dest);
      recovery = dest;
    }
    this.dropSubtree(path);
    return recovery;
  }

  async restoreTrash(recovery: string, path: string): Promise<void> {
    path = normalizePath(path);
    if (!recovery.startsWith('.trash/')) throw new Error('Invalid recovery path');
    if (await this.guard?.('restore', path, undefined, recovery)) return;
    if (await this.fs.stat(path)) throw new Error(`"${path}" already exists`);
    const stat = await this.fs.stat(recovery);
    if (!stat || stat.type !== 'file') throw new Error('The recovery file is missing');
    await this.fs.mkdir(dirname(path));
    await this.fs.rename(recovery, path);
    this.applyWrite(path, stat);
  }

  /** Trashes unchanged text, restoring it if the disk or caller changes during the move. */
  async trashIfUnchanged(path: string, text: string, unchanged: () => boolean): Promise<boolean> {
    const { guardedTrash } = await import('./guardedTrash');
    if (this.guardedDeletes.has(path)) return false;
    this.guardedDeletes.add(path);
    try {
      return await guardedTrash(this, path, text, unchanged, () => this.dropSubtree(path));
    } finally {
      this.guardedDeletes.delete(path);
    }
  }

  private dropSubtree(path: string, external = false): void {
    const gone = this.subtree(path).sort((a, b) => b.path.length - a.path.length);
    for (const e of gone) {
      this.untrack(e.path);
      this.emit('delete', e, external);
    }
  }

  /** A path that does not exist yet: "Untitled.md", "Untitled 1.md" and so on. */
  availablePath(folder: string, baseName: string, ext: string): string {
    const suffix = ext ? `.${ext}` : '';
    let candidate = joinPath(folder, baseName + suffix);
    for (let i = 1; this.findCaseInsensitive(candidate); i++) candidate = joinPath(folder, `${baseName} ${i}${suffix}`);
    return candidate;
  }

  /**
   * Reports writes made to `fs` outside this class (sync, bulk import) so the tree and every
   * observer catch up. Same handling as watcher events: dot paths are skipped and duplicates of
   * what the watcher already reported change nothing.
   */
  applyExternalChanges(events: FsEvent[]): void {
    this.onFsEvents(events);
  }

  private onFsEvents(events: FsEvent[]): void {
    for (const ev of events) {
      if (ev.path.split('/').some((s) => s.startsWith('.'))) continue;
      if (ev.type === 'delete') {
        if (this.guardedDeletes.has(ev.path)) continue;
        if (this.entries.has(ev.path)) this.dropSubtree(ev.path, true);
        continue;
      }
      const own = this.ownWrites.get(ev.path);
      if (own !== undefined && own >= ev.stat.mtime) continue;
      this.ownWrites.delete(ev.path);
      const existing = this.entries.get(ev.path);
      if (!existing) {
        this.emit('create', this.track(ev.path, ev.stat), true);
      } else if (!existing.isFolder && (existing.stat.mtime !== ev.stat.mtime || existing.stat.size !== ev.stat.size)) {
        existing.stat = ev.stat;
        this.emit('modify', existing);
      }
    }
  }
}
