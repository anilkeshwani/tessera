import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem, type FileInfo } from '@capacitor/filesystem';
import type { DirEntry, FileStat, FsEvent, VaultFS } from './VaultFS';
import { dirname, isInside, normalizePath } from '../path';
import { mapLimit } from '@/platform/concurrency';
import { diffSnapshots, toSnapshot } from '@/platform/snapshotDiff';

const WALK_CONCURRENCY = 6;
const READ_CONCURRENCY = 8;
/** A multiple of 3 so every base64 chunk is self-contained (no padding mid-stream). */
const CHUNK_BYTES = 3 * 1024 * 1024;

/**
 * Where a vault lives. `directory` roots are relative to a Capacitor directory (iOS and Android
 * Documents); `absolute` roots are plain paths in shared storage and need "all files access" on Android.
 */
export type CapacitorRoot = { directory: Directory; path: string } | { directory?: undefined; absolute: string };

function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isMissing = (e: unknown): boolean => /not exist|no such|not found|couldn.t be opened|0008|ENOENT/i.test(String((e as Error)?.message ?? e));

/** VaultFS over `@capacitor/filesystem`. There is no watcher: `watch` re-lists the vault when the app resumes. */
export class CapacitorFS implements VaultFS {
  readonly kind = 'capacitor';
  private snapshot: Map<string, FileStat> | null = null;

  constructor(readonly name: string, private root: CapacitorRoot) {}

  private target(path: string): { path: string; directory?: Directory } {
    const p = normalizePath(path);
    if (this.root.directory) return { path: [this.root.path, p].filter(Boolean).join('/'), directory: this.root.directory };
    return { path: `file://${this.root.absolute}${p ? '/' + p : ''}` };
  }

  private toStat(f: Pick<FileInfo, 'type' | 'size' | 'mtime' | 'ctime'>): FileStat {
    const mtime = Math.round(Number(f.mtime) || 0);
    return { type: f.type === 'directory' ? 'folder' : 'file', size: f.type === 'directory' ? 0 : Number(f.size) || 0, mtime, ctime: Math.round(Number(f.ctime) || mtime) };
  }

  /** Creates the vault root folder. Idempotent. */
  async ensureRoot(): Promise<void> {
    await this.mkdir('');
  }

  private async readdir(folder: string, includeHidden: boolean): Promise<DirEntry[]> {
    let files: FileInfo[];
    try {
      files = (await Filesystem.readdir(this.target(folder))).files;
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
    return files
      .filter((f) => includeHidden || !f.name.startsWith('.'))
      .map((f) => ({ path: normalizePath(folder ? `${folder}/${f.name}` : f.name), stat: this.toStat(f) }));
  }

  async listAll(): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    const queue = [''];
    // Breadth-first by level so each level's folders list in parallel under a concurrency cap.
    while (queue.length) {
      const level = queue.splice(0);
      const results = await mapLimit(level, WALK_CONCURRENCY, (f) => this.readdir(f, false));
      for (const entries of results) {
        for (const e of entries) {
          out.push(e);
          if (e.stat.type === 'folder') queue.push(e.path);
        }
      }
    }
    return out;
  }

  list(folder: string): Promise<DirEntry[]> {
    return this.readdir(normalizePath(folder), true);
  }

  async stat(path: string): Promise<FileStat | null> {
    const p = normalizePath(path);
    if (p === '') return { type: 'folder', size: 0, mtime: 0, ctime: 0 };
    try {
      return this.toStat(await Filesystem.stat(this.target(p)));
    } catch {
      return null;
    }
  }

  async readText(path: string): Promise<string> {
    const r = await Filesystem.readFile({ ...this.target(path), encoding: Encoding.UTF8 });
    return typeof r.data === 'string' ? r.data : await (r.data as Blob).text();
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
    const t = this.target(path);
    const st = await this.stat(path);
    if (!st) throw new Error(`ENOENT: ${path}`);
    if (st.size <= CHUNK_BYTES) {
      const r = await Filesystem.readFile(t);
      return typeof r.data === 'string' ? b64decode(r.data) : new Uint8Array(await (r.data as Blob).arrayBuffer());
    }
    const out = new Uint8Array(st.size);
    for (let offset = 0; offset < st.size; offset += CHUNK_BYTES) {
      const r = await Filesystem.readFile({ ...t, offset, length: Math.min(CHUNK_BYTES, st.size - offset) });
      out.set(b64decode(r.data as string), offset);
    }
    return out;
  }

  private async afterWrite(path: string): Promise<FileStat> {
    const st = (await this.stat(path)) ?? { type: 'file' as const, size: 0, mtime: Date.now(), ctime: Date.now() };
    // Own writes enter the snapshot so the next resume check does not report them as external changes.
    this.snapshot?.set(normalizePath(path), st);
    return st;
  }

  async writeText(path: string, data: string): Promise<FileStat> {
    await Filesystem.writeFile({ ...this.target(path), data, encoding: Encoding.UTF8, recursive: true });
    return this.afterWrite(path);
  }

  async writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    const t = this.target(path);
    const first = data.subarray(0, CHUNK_BYTES);
    await Filesystem.writeFile({ ...t, data: b64encode(first), recursive: true });
    for (let offset = CHUNK_BYTES; offset < data.length; offset += CHUNK_BYTES) {
      await Filesystem.appendFile({ ...t, data: b64encode(data.subarray(offset, offset + CHUNK_BYTES)) });
    }
    return this.afterWrite(path);
  }

  async mkdir(path: string): Promise<void> {
    try {
      await Filesystem.mkdir({ ...this.target(path), recursive: true });
    } catch (e) {
      // Some platform versions throw when the folder already exists.
      if ((await this.stat(path))?.type !== 'folder') throw e;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const a = normalizePath(from);
    const b = normalizePath(to);
    if (!(await this.stat(a))) throw new Error(`ENOENT: ${a}`);
    if (await this.stat(b)) throw new Error(`EEXIST: ${b}`);
    if (isInside(b, a)) throw new Error(`EINVAL: cannot move ${a} into itself`);
    await this.mkdir(dirname(b));
    const ta = this.target(a);
    const tb = this.target(b);
    await Filesystem.rename({ from: ta.path, to: tb.path, directory: ta.directory, toDirectory: tb.directory });
    if (this.snapshot) {
      for (const [p, st] of [...this.snapshot]) {
        if (!isInside(p, a)) continue;
        this.snapshot.delete(p);
        this.snapshot.set(b + p.slice(a.length), st);
      }
    }
  }

  async remove(path: string): Promise<void> {
    const p = normalizePath(path);
    if (p === '') throw new Error('EINVAL: cannot remove the vault root');
    const st = await this.stat(p);
    if (!st) return;
    if (st.type === 'folder') await Filesystem.rmdir({ ...this.target(p), recursive: true });
    else await Filesystem.deleteFile(this.target(p));
    if (this.snapshot) for (const k of [...this.snapshot.keys()]) if (isInside(k, p)) this.snapshot.delete(k);
  }

  async resourceUrl(path: string): Promise<string> {
    const t = this.target(path);
    const uri = t.directory ? (await Filesystem.getUri({ path: t.path, directory: t.directory })).uri : t.path;
    return Capacitor.convertFileSrc(uri);
  }

  /** Re-lists the vault and returns what changed since the last check. The first call only records a baseline. */
  async checkForChanges(): Promise<FsEvent[]> {
    const entries = await this.listAll();
    const prev = this.snapshot;
    this.snapshot = toSnapshot(entries);
    return prev ? diffSnapshots(prev, entries) : [];
  }

  watch(onEvents: (events: FsEvent[]) => void): () => void {
    let stopped = false;
    let removeListener: (() => void) | null = null;
    let busy = false;
    const check = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const events = await this.checkForChanges();
        if (!stopped && events.length) onEvents(events);
      } catch {
        // A failed re-list leaves the old baseline in place; the next resume retries.
      } finally {
        busy = false;
      }
    };
    void this.checkForChanges().catch(() => {});
    void import('@capacitor/app').then(async ({ App }) => {
      const handle = await App.addListener('appStateChange', (s) => {
        if (s.isActive) void check();
      });
      if (stopped) void handle.remove();
      else removeListener = () => void handle.remove();
    });
    return () => {
      stopped = true;
      removeListener?.();
      this.snapshot = null;
    };
  }
}

