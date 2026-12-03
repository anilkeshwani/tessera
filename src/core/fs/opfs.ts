import type { DirEntry, FileStat, VaultFS } from './VaultFS';
import { mimeOf } from './memory';
import { basename, dirname, isInside, normalizePath } from '../path';
import { mapLimit } from '@/platform/concurrency';
import { LRU } from '@/platform/lru';

const enc = new TextEncoder();

const WALK_CONCURRENCY = 24;
const READ_CONCURRENCY = 16;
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

/**
 * VaultFS over the Origin Private File System. Each vault is a directory under `vaults/`.
 * OPFS has no change events and no creation time, so `ctime` equals `mtime` and `watch` is absent.
 */
export class OpfsFS implements VaultFS {
  readonly kind = 'opfs';
  private dirs = new Map<string, Dir>();
  private urls = new LRU<string, string>(URL_CACHE_SIZE, (_k, url) => URL.revokeObjectURL(url));
  private writer = new WriterWorker();

  constructor(readonly name: string, private root: Dir, private rootSegments: string[] = []) {}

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

  async listAll(): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    await this.walk('', false, true, out);
    return out;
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

  async readText(path: string): Promise<string> {
    return (await this.readFile(path)).text();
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
    return new Uint8Array(await (await this.readFile(path)).arrayBuffer());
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
    const st = await this.stat(path);
    return st ?? { type: 'file', size: data.byteLength, mtime: Date.now(), ctime: Date.now() };
  }

  writeText(path: string, data: string): Promise<FileStat> {
    return this.write(path, enc.encode(data));
  }

  writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    return this.write(path, data);
  }

  async mkdir(path: string): Promise<void> {
    await this.dir(normalizePath(path), true);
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
        return;
      } catch (e) {
        // Some engines expose move() but reject it for OPFS entries; fall through to copy.
        if ((e as DOMException).name === 'NoModificationAllowedError') throw e;
      }
    }
    await this.copyTree(from, to, st.type);
    await this.removeNoForget(from);
    this.forget(from);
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

