/**
 * On-disk cache of remote note text for one vault, so a warm open transfers only the listing and
 * cached notes stay readable offline. Node-only; no `electron`.
 *
 * Layout under the vault's cache folder:
 *   index.json            [path, { mtime, size, hash, bytes, atime }] pairs, written atomically and debounced
 *   listing.json          the last known listing, for opening offline
 *   text/<xx>/<sha256>    one file per vault path, named by the SHA-256 of the path
 *   pending-config/       config writes waiting for the connection (see manager.ts)
 *
 * Server paths are untrusted. No file name is ever built from a path: blobs and pending files are
 * named by a hash of the path, and paths are only data inside JSON.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DirEntry, FileStat } from '../../src/core/fs/VaultFS';

export const DEFAULT_CACHE_CAP = 512 * 1024 * 1024;
const INDEX_VERSION = 1;

export interface CacheEntry {
  mtime: number;
  size: number;
  /** SHA-256 hex of the UTF-8 text. */
  hash: string;
  /** Byte length of the stored text. */
  bytes: number;
  /** Last use, for least-recently-used eviction. */
  atime: number;
}

export const sha256 = (data: string | Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');

const MAX_PATH = 4096;

/** A vault-relative POSIX path that is safe to use as data: no NUL, no `..`, `.` or empty segment, not absolute. */
export function isSafeVaultPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH) return false;
  if (p.includes('\0') || p.includes('\\') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function isFileStat(s: unknown): s is FileStat {
  const v = s as FileStat | null;
  return !!v && typeof v === 'object' && (v.type === 'file' || v.type === 'folder') && finite(v.size) && finite(v.mtime) && finite(v.ctime);
}

export function isDirEntry(e: unknown): e is DirEntry {
  const v = e as DirEntry | null;
  return !!v && typeof v === 'object' && isSafeVaultPath(v.path) && isFileStat(v.stat);
}

function isCacheEntry(e: unknown): e is CacheEntry {
  const v = e as CacheEntry | null;
  return !!v && typeof v === 'object' && finite(v.mtime) && finite(v.size) && finite(v.bytes) && v.bytes >= 0 && finite(v.atime) && typeof v.hash === 'string' && /^[0-9a-f]{64}$/.test(v.hash);
}

/** Writes a file through a temporary sibling and a rename, so readers never see a partial file. */
export function writeFileAtomicSync(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, file);
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}

export interface TextCacheOptions {
  dir: string;
  capBytes?: number;
  now?: () => number;
  /** Delay of the debounced index and listing writes. */
  persistDelayMs?: number;
  log?(message: string): void;
}

export class TextCache {
  readonly dir: string;
  private entries = new Map<string, CacheEntry>();
  private total = 0;
  private listing: DirEntry[] | null | undefined;
  private listingDirty = false;
  private indexDirty = false;
  private timer: NodeJS.Timeout | null = null;
  private writes = new Set<Promise<void>>();
  private readonly cap: number;
  private readonly now: () => number;
  private readonly delay: number;
  private closed = false;

  constructor(private o: TextCacheOptions) {
    this.dir = o.dir;
    this.cap = o.capBytes ?? DEFAULT_CACHE_CAP;
    this.now = o.now ?? Date.now;
    this.delay = o.persistDelayMs ?? 1000;
    this.loadIndex();
  }

  /** Bytes of text held, the sum over entries. */
  get size(): number {
    return this.total;
  }

  has(p: string): boolean {
    return this.entries.has(p);
  }

  entry(p: string): CacheEntry | undefined {
    const e = this.entries.get(p);
    return e && { ...e };
  }

  private blobPath(p: string): string {
    const h = sha256(p);
    return path.join(this.dir, 'text', h.slice(0, 2), h);
  }

  private loadIndex(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) as { v?: unknown; entries?: unknown };
      if (raw?.v !== INDEX_VERSION || !Array.isArray(raw.entries)) return;
      for (const pair of raw.entries as unknown[]) {
        if (!Array.isArray(pair) || pair.length !== 2 || !isSafeVaultPath(pair[0]) || !isCacheEntry(pair[1])) continue;
        const [p, e] = pair as [string, CacheEntry];
        const prev = this.entries.get(p);
        if (prev) this.total -= prev.bytes;
        this.entries.set(p, { mtime: e.mtime, size: e.size, hash: e.hash, bytes: e.bytes, atime: e.atime });
        this.total += e.bytes;
      }
    } catch {
      // No index yet, or an unreadable one: start empty. Orphaned blobs are overwritten on reuse.
    }
  }

  /** The cached text when its hash still matches the index; a damaged or missing blob drops the entry. */
  async get(p: string): Promise<{ text: string; entry: CacheEntry } | null> {
    const e = this.entries.get(p);
    if (!e) return null;
    let buf: Buffer;
    try {
      buf = await fs.promises.readFile(this.blobPath(p));
    } catch {
      if (this.entries.get(p) === e) this.drop(p);
      return null;
    }
    if (buf.length !== e.bytes || sha256(buf) !== e.hash) {
      if (this.entries.get(p) === e) this.drop(p);
      return null;
    }
    e.atime = this.now();
    this.indexDirty = true;
    this.schedule();
    return { text: buf.toString('utf8'), entry: { ...e } };
  }

  /**
   * Stores text read from or written to the server with the stat the server gave for it. Returns the
   * entry at once; the blob is written in the background and the index points at it only afterwards.
   */
  put(p: string, text: string, stat: FileStat): CacheEntry {
    const data = Buffer.from(text, 'utf8');
    const entry: CacheEntry = { mtime: stat.mtime, size: stat.size, hash: sha256(data), bytes: data.length, atime: this.now() };
    if (this.closed || !isSafeVaultPath(p)) return { ...entry };
    if (data.length > this.cap) {
      this.drop(p);
      return { ...entry };
    }
    const w = writeFileAtomic(this.blobPath(p), data).then(
      () => {
        if (this.closed) return;
        const prev = this.entries.get(p);
        if (prev) this.total -= prev.bytes;
        this.entries.set(p, entry);
        this.total += entry.bytes;
        this.indexDirty = true;
        this.evict();
        this.schedule();
      },
      (e) => this.o.log?.(`text cache write failed: ${(e as Error).message}`),
    );
    this.writes.add(w);
    void w.finally(() => this.writes.delete(w));
    return { ...entry };
  }

  drop(p: string): void {
    const e = this.entries.get(p);
    if (!e) return;
    this.entries.delete(p);
    this.total -= e.bytes;
    this.indexDirty = true;
    void fs.promises.unlink(this.blobPath(p)).catch(() => {});
    this.schedule();
  }

  /** Drops a path and everything below it. */
  dropTree(p: string): void {
    const prefix = `${p}/`;
    for (const k of [...this.entries.keys()]) if (k === p || k.startsWith(prefix)) this.drop(k);
  }

  private evict(): void {
    if (this.total <= this.cap) return;
    const byAge = [...this.entries].sort((a, b) => a[1].atime - b[1].atime);
    for (const [p] of byAge) {
      if (this.total <= this.cap) break;
      this.drop(p);
    }
  }

  // ---- listing --------------------------------------------------------------------------------

  /** The listing saved by an earlier session, or null. Entries that fail validation are dropped. */
  persistedListing(): DirEntry[] | null {
    if (this.listing !== undefined) return this.listing && this.listing.map((e) => ({ path: e.path, stat: { ...e.stat } }));
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir, 'listing.json'), 'utf8')) as { v?: unknown; entries?: unknown };
      this.listing = raw?.v === INDEX_VERSION && Array.isArray(raw.entries) ? (raw.entries as unknown[]).filter(isDirEntry) : null;
    } catch {
      this.listing = null;
    }
    return this.persistedListing();
  }

  setListing(entries: DirEntry[]): void {
    this.listing = entries.map((e) => ({ path: e.path, stat: { ...e.stat } }));
    this.listingDirty = true;
    this.schedule();
  }

  // ---- persistence ----------------------------------------------------------------------------

  private schedule(): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.persistNow();
    }, this.delay);
    this.timer.unref?.();
  }

  /** Writes the index and the listing now if they changed. Synchronous, so it is safe at quit. */
  persistNow(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      if (this.indexDirty) {
        this.indexDirty = false;
        writeFileAtomicSync(path.join(this.dir, 'index.json'), JSON.stringify({ v: INDEX_VERSION, entries: [...this.entries] }));
      }
      if (this.listingDirty && this.listing) {
        this.listingDirty = false;
        writeFileAtomicSync(path.join(this.dir, 'listing.json'), JSON.stringify({ v: INDEX_VERSION, entries: this.listing }));
      }
    } catch (e) {
      this.o.log?.(`text cache index write failed: ${(e as Error).message}`);
    }
  }

  /** Waits for blob writes in flight, then persists. For tests and orderly shutdown. */
  async flush(): Promise<void> {
    while (this.writes.size) await Promise.allSettled([...this.writes]);
    this.persistNow();
  }

  close(): void {
    this.persistNow();
    this.closed = true;
  }
}
