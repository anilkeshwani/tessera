import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import type { DirEntry, FileStat, FsEvent, VaultFS } from './VaultFS';
import { mimeOf } from './memory';
import { basename, dirname, isInside, normalizePath } from '../path';
import { mapLimit } from '@/platform/concurrency';
import { LRU } from '@/platform/lru';
import { diffSnapshots } from '@/platform/snapshotDiff';

const enc = new TextEncoder();

const WALK_CONCURRENCY = 24;
const READ_CONCURRENCY = 32;
const URL_CACHE_SIZE = 200;

type Dir = FileSystemDirectoryHandle;
type FileH = FileSystemFileHandle;
type DirIterable = { entries(): AsyncIterable<[string, FileSystemHandle]> };
type Movable = { move?: (dest: Dir, name?: string) => Promise<void> };

function isNotFound(e: unknown): boolean {
  const n = (e as DOMException | undefined)?.name;
  return n === 'NotFoundError' || n === 'TypeMismatchError';
}

const hasCreateWritable = (): boolean =>
  typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype;

/** Asks the browser not to evict site storage. Safe to call repeatedly; resolves false when unsupported. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return (await navigator.storage.persisted?.()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}

export function opfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

/** Serializes writes to a dedicated worker when the main thread cannot write OPFS files. */
class WriterWorker {
  private worker: Worker | null = null;
  private next = 1;
  private pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();

  write(segments: string[], data: Uint8Array): Promise<void> {
    if (!this.worker) {
      this.worker = new Worker(new URL('../../platform/opfsWriter.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; error?: string }>) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        this.pending.delete(ev.data.id);
        if (ev.data.ok) p.resolve();
        else p.reject(new Error(ev.data.error));
      };
      this.worker.onerror = (ev) => {
        for (const p of this.pending.values()) p.reject(new Error(ev.message));
        this.pending.clear();
      };
    }
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // Copy: the caller may keep using its buffer, and transferring would detach it.
      const copy = data.slice();
      this.worker!.postMessage({ id, segments, data: copy }, [copy.buffer]);
    });
  }
}

let sharedWriter: WriterWorker | null = null;

// ---- cached listing ----
// Listing 10,000 OPFS files costs one getFile() per file (about 400 ms), which would hold back the
// first paint. The last known listing is kept per vault and returned at once; a background walk then
// reports any difference through `watch`.

type ListingRow = [path: string, folder: 0 | 1, size: number, mtime: number];

const LISTING_PERSIST_MS = 400;
const latestListing = new Map<string, Map<string, FileStat>>();
let listingStore: UseStore | null | undefined;

function getListingStore(): UseStore | null {
  if (listingStore === undefined) {
    try {
      listingStore = typeof indexedDB === 'undefined' ? null : createStore('tessera-listing', 'listings');
    } catch {
      listingStore = null;
    }
  }
  return listingStore;
}

async function loadListing(key: string): Promise<Map<string, FileStat> | null> {
  const mem = latestListing.get(key);
  if (mem) return new Map(mem);
  const store = getListingStore();
  if (!store) return null;
  try {
    const rows = await get<ListingRow[]>(key, store);
    if (!Array.isArray(rows)) return null;
    const out = new Map<string, FileStat>();
    for (const [path, folder, size, mtime] of rows) out.set(path, folder ? { type: 'folder', size: 0, mtime: 0, ctime: 0 } : { type: 'file', size, mtime, ctime: mtime });
    return out;
  } catch {
    return null;
  }
}

const isHiddenPath = (path: string) => path.split('/').some((s) => s.startsWith('.'));

/**
 * VaultFS over the Origin Private File System. Each vault is a directory under `vaults/`.
 * OPFS has no change events and no creation time, so `ctime` equals `mtime` and `watch` is absent.
 */
export class OpfsFS implements VaultFS {
  readonly kind = 'opfs';
  private dirs = new Map<string, Dir>();
  private urls = new LRU<string, string>(URL_CACHE_SIZE, (_k, url) => URL.revokeObjectURL(url));
  private writer = new WriterWorker();
  /** Known non-hidden entries, kept in step with our own writes. Null until the first listing. */
  private listing: Map<string, FileStat> | null = null;
  /** Paths written while the background walk runs; the walk may have missed them. */
  private touched: Set<string> | null = null;
  private watchers = new Set<(events: FsEvent[]) => void>();
  private unsent: FsEvent[] = [];
  /** Pending while the background walk checks a cached listing; true once its changes reached the watchers. */
  private settled: Promise<boolean> | null = null;
  private settle: ((ok: boolean) => void) | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly name: string, private root: Dir, private rootSegments: string[] = []) {}

  /** The vault's registry id (its directory under `vaults/`), or null for a root opened another way. */
  get vaultId(): string | null {
    return this.rootSegments[0] === 'vaults' && this.rootSegments[1] ? this.rootSegments[1] : null;
  }

  /** Opens (and creates) the directory `vaults/<id>` and wraps it. */
  static async open(id: string, name = id): Promise<OpfsFS> {
    void requestPersistence();
    const top = await navigator.storage.getDirectory();
    const vaults = await top.getDirectoryHandle('vaults', { create: true });
    const root = await vaults.getDirectoryHandle(id, { create: true });
    return new OpfsFS(name, root, ['vaults', id]);
  }

  /** Deletes the directory of a vault. Used by the web host when a vault is removed. */
  static async destroy(id: string): Promise<void> {
    const key = `vaults/${id}`;
    latestListing.delete(key);
    const store = getListingStore();
    if (store) await del(key, store).catch(() => {});
    const top = await navigator.storage.getDirectory();
    try {
      const vaults = await top.getDirectoryHandle('vaults');
      await vaults.removeEntry(id, { recursive: true });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  private async dir(path: string, create = false): Promise<Dir> {
    if (path === '') return this.root;
    const cached = this.dirs.get(path);
    if (cached) return cached;
    let cur = this.root;
    let acc = '';
    for (const seg of path.split('/')) {
      acc = acc ? `${acc}/${seg}` : seg;
      const hit = this.dirs.get(acc);
      if (hit) {
        cur = hit;
        continue;
      }
      cur = await cur.getDirectoryHandle(seg, { create });
      this.dirs.set(acc, cur);
    }
    return cur;
  }

  private forget(path: string): void {
    for (const k of [...this.dirs.keys()]) if (isInside(k, path)) this.dirs.delete(k);
    this.urls.deleteWhere((k) => isInside(k.slice(0, k.lastIndexOf('\0')), path));
  }

  private async fileHandle(path: string, create = false): Promise<FileH> {
    const parent = await this.dir(dirname(path), create);
    return parent.getFileHandle(basename(path), { create });
  }

  private static fileStat(f: File): FileStat {
    return { type: 'file', size: f.size, mtime: f.lastModified, ctime: f.lastModified };
  }

  private static readonly FOLDER: FileStat = { type: 'folder', size: 0, mtime: 0, ctime: 0 };

  private async walk(path: string, includeHidden: boolean, recursive: boolean, out: DirEntry[]): Promise<void> {
    const dir = await this.dir(path);
    const files: { path: string; handle: FileH }[] = [];
    const folders: string[] = [];
    for await (const [name, handle] of (dir as unknown as DirIterable).entries()) {
      if (!includeHidden && name.startsWith('.')) continue;
      const p = path ? `${path}/${name}` : name;
      if (handle.kind === 'directory') {
        out.push({ path: p, stat: OpfsFS.FOLDER });
        folders.push(p);
        this.dirs.set(p, handle as Dir);
      } else {
        files.push({ path: p, handle: handle as FileH });
      }
    }
    const stats = await mapLimit(files, WALK_CONCURRENCY, async (f) => {
      try {
        return OpfsFS.fileStat(await f.handle.getFile());
      } catch {
        return null;
      }
    });
    files.forEach((f, i) => stats[i] && out.push({ path: f.path, stat: stats[i]! }));
    if (recursive) await Promise.all(folders.map((p) => this.walk(p, includeHidden, true, out)));
  }

  private get listingKey(): string {
    return this.rootSegments.join('/');
  }

  /** The first call answers from the last known listing when there is one and checks it in the background. */
  async listAll(): Promise<DirEntry[]> {
    if (!this.listing) {
      const cached = await loadListing(this.listingKey);
      if (cached && !this.listing) {
        this.listing = cached;
        this.touched = new Set();
        this.settled = new Promise((resolve) => (this.settle = resolve));
        void this.verifyListing();
        return [...cached].map(([path, stat]) => ({ path, stat: { ...stat } }));
      }
    }
    const out = await this.walkAll();
    this.listing = new Map(out.map((e) => [e.path, { ...e.stat }]));
    this.saveListing();
    return out;
  }

  private async walkAll(): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    await this.walk('', false, true, out);
    return out;
  }

  private async verifyListing(): Promise<void> {
    let fresh: DirEntry[];
    try {
      fresh = await this.walkAll();
    } catch (err) {
      console.warn('could not list the vault', err);
      this.touched = null;
      this.finishSettle(false);
      return;
    }
    const listing = this.listing!;
    const touched = this.touched!;
    this.touched = null;
    const skip = (p: string) => [...touched].some((t) => isInside(p, t) || isInside(t, p));
    const events = diffSnapshots(listing, fresh).filter((ev) => !touched.size || !skip(ev.path));
    for (const ev of events) {
      if (ev.type === 'delete') listing.delete(ev.path);
      else listing.set(ev.path, { ...ev.stat });
    }
    this.saveListing();
    if (events.length && !this.watchers.size) {
      // Settles when watch() delivers these.
      this.unsent.push(...events);
      return;
    }
    if (events.length) for (const w of this.watchers) w(events);
    this.finishSettle(true);
  }

  private finishSettle(ok: boolean): void {
    this.settle?.(ok);
    this.settle = null;
  }

  /**
   * Resolves once the background check of a cached listing has finished and its changes went out
   * through `watch`: true on success, false when the walk failed. Null when no check is pending.
   */
  listingSettled(): Promise<boolean> | null {
    return this.settle ? this.settled : null;
  }

  /** Reports differences between the cached listing returned by `listAll` and the files in storage. */
  watch(onEvents: (events: FsEvent[]) => void): () => void {
    this.watchers.add(onEvents);
    if (this.unsent.length) {
      const events = this.unsent;
      this.unsent = [];
      queueMicrotask(() => {
        onEvents(events);
        this.finishSettle(true);
      });
    }
    return () => this.watchers.delete(onEvents);
  }

  private saveListing(): void {
    if (!this.listing) return;
    latestListing.set(this.listingKey, this.listing);
    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => void this.persistListing(), LISTING_PERSIST_MS);
  }

  private async persistListing(): Promise<void> {
    this.persistTimer = undefined;
    const store = getListingStore();
    if (!store || !this.listing) return;
    const rows: ListingRow[] = [];
    for (const [path, st] of this.listing) rows.push([path, st.type === 'folder' ? 1 : 0, st.size, st.mtime]);
    try {
      await set(this.listingKey, rows, store);
    } catch {
      // The walk on the next start still finds everything.
    }
  }

  private noteEntry(path: string, stat: FileStat): void {
    if (!this.listing || isHiddenPath(path)) return;
    this.touched?.add(path);
    for (let p = dirname(path); p && !this.listing.has(p); p = dirname(p)) this.listing.set(p, { type: 'folder', size: 0, mtime: 0, ctime: 0 });
    this.listing.set(path, { ...stat });
    this.saveListing();
  }

  private noteRemoved(path: string): void {
    if (!this.listing) return;
    this.touched?.add(path);
    for (const k of [...this.listing.keys()]) if (isInside(k, path)) this.listing.delete(k);
    this.saveListing();
  }

  async list(folder: string): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    try {
      await this.walk(normalizePath(folder), true, false, out);
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    return out;
  }

  async stat(path: string): Promise<FileStat | null> {
    path = normalizePath(path);
    if (path === '') return { type: 'folder', size: 0, mtime: 0, ctime: 0 };
    try {
      const parent = await this.dir(dirname(path));
      try {
        return OpfsFS.fileStat(await (await parent.getFileHandle(basename(path))).getFile());
      } catch (e) {
        if ((e as DOMException).name !== 'TypeMismatchError') throw e;
        await parent.getDirectoryHandle(basename(path));
        return { ...OpfsFS.FOLDER };
      }
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  private async readFile(path: string): Promise<File> {
    try {
      return await (await this.fileHandle(normalizePath(path))).getFile();
    } catch (e) {
      if (isNotFound(e)) throw new Error(`ENOENT: ${path}`);
      throw e;
    }
  }

  /**
   * Reads a file's content. A File snapshot taken just before a write commits fails with
   * NotReadableError or NotFoundError when read, so the read is retried on a fresh snapshot.
   * A missing file fails in readFile with ENOENT and is not retried.
   */
  private async readContent<T>(path: string, read: (f: File) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await read(await this.readFile(path));
      } catch (e) {
        const name = (e as DOMException)?.name;
        if ((name !== 'NotReadableError' && name !== 'NotFoundError') || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 5 * (attempt + 1)));
      }
    }
  }

  async readText(path: string): Promise<string> {
    return this.readContent(path, (f) => f.text());
  }

  async readTextMany(paths: string[]): Promise<(string | null)[]> {
    return mapLimit(paths, READ_CONCURRENCY, async (p) => {
      try {
        return await this.readText(p);
      } catch {
        return null;
      }
    });
  }

  async readBinary(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.readContent(path, (f) => f.arrayBuffer()));
  }

  private async write(path: string, data: Uint8Array): Promise<FileStat> {
    path = normalizePath(path);
    if (path === '') throw new Error('EISDIR: vault root');
    if (hasCreateWritable()) {
      const handle = await this.fileHandle(path, true);
      const w = await handle.createWritable();
      try {
        await w.write(data as BufferSource);
      } catch (e) {
        await w.abort().catch(() => {});
        throw e;
      }
      await w.close();
    } else {
      await this.dir(dirname(path), true);
      sharedWriter ??= new WriterWorker();
      await sharedWriter.write([...this.rootSegments, ...path.split('/')], data);
    }
    this.urls.deleteWhere((k) => k.startsWith(path + '\0'));
    const st = (await this.stat(path)) ?? { type: 'file', size: data.byteLength, mtime: Date.now(), ctime: Date.now() };
    this.noteEntry(path, st);
    return st;
  }

  writeText(path: string, data: string): Promise<FileStat> {
    return this.write(path, enc.encode(data));
  }

  writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    return this.write(path, data);
  }

  async mkdir(path: string): Promise<void> {
    path = normalizePath(path);
    await this.dir(path, true);
    if (path) this.noteEntry(path, { type: 'folder', size: 0, mtime: 0, ctime: 0 });
  }

  async rename(from: string, to: string): Promise<void> {
    from = normalizePath(from);
    to = normalizePath(to);
    const st = await this.stat(from);
    if (!st) throw new Error(`ENOENT: ${from}`);
    if (await this.stat(to)) throw new Error(`EEXIST: ${to}`);
    if (st.type === 'folder' && isInside(to, from)) throw new Error(`EINVAL: cannot move ${from} into itself`);
    const destDir = await this.dir(dirname(to), true);
    const parent = await this.dir(dirname(from));
    const source = st.type === 'file' ? await parent.getFileHandle(basename(from)) : await parent.getDirectoryHandle(basename(from));
    const move = (source as unknown as Movable).move;
    if (typeof move === 'function') {
      try {
        await move.call(source, destDir, basename(to));
        this.forget(from);
        this.noteMoved(from, to);
        return;
      } catch (e) {
        // Some engines expose move() but reject it for OPFS entries; fall through to copy.
        if ((e as DOMException).name === 'NoModificationAllowedError') throw e;
      }
    }
    await this.copyTree(from, to, st.type);
    await this.removeNoForget(from);
    this.forget(from);
    this.noteMoved(from, to);
  }

  private noteMoved(from: string, to: string): void {
    if (!this.listing) return;
    const moved: [string, FileStat][] = [];
    for (const [k, st] of this.listing) if (isInside(k, from)) moved.push([to + k.slice(from.length), st]);
    this.noteRemoved(from);
    for (const [k, st] of moved) this.noteEntry(k, st);
  }

  private async copyTree(from: string, to: string, type: 'file' | 'folder'): Promise<void> {
    if (type === 'file') {
      await this.write(to, await this.readBinary(from));
      return;
    }
    await this.dir(to, true);
    const children = await this.list(from);
    await mapLimit(children, 8, (c) => this.copyTree(c.path, to + c.path.slice(from.length), c.stat.type));
  }

  private async removeNoForget(path: string): Promise<void> {
    if (path === '') throw new Error('EINVAL: cannot remove the vault root');
    try {
      const parent = await this.dir(dirname(path));
      await parent.removeEntry(basename(path), { recursive: true });
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async remove(path: string): Promise<void> {
    path = normalizePath(path);
    await this.removeNoForget(path);
    this.forget(path);
    this.noteRemoved(path);
  }

  async resourceUrl(path: string): Promise<string> {
    path = normalizePath(path);
    const file = await this.readFile(path);
    const key = `${path}\0${file.lastModified}:${file.size}`;
    const hit = this.urls.get(key);
    if (hit) return hit;
    // slice() keeps the Blob backed by the file on disk instead of copying it into memory.
    const url = URL.createObjectURL(file.slice(0, file.size, mimeOf(basename(path))));
    this.urls.set(key, url);
    return url;
  }

  /** Revokes every cached blob URL. Call when the vault is closed. */
  dispose(): void {
    this.urls.clear();
  }
}

