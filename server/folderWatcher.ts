import fs from 'node:fs';
import path from 'node:path';
import { isHiddenPath } from '../electron/pathGuards';

/** The one hidden file the renderer wants events for; the vault index ignores every other dot path. */
const KEYBINDINGS_PATH = '.tessera/keybindings.json';
const DEFAULT_MAX_WATCHES = 8192;
const INOTIFY_LIMIT_FILE = '/proc/sys/fs/inotify/max_user_watches';

export type WatchFn = (path: string, options: { persistent: boolean }, listener: (event: string, filename: string | Buffer | null) => void) => fs.FSWatcher;

export interface FolderWatchStatus {
  state: 'ok' | 'degraded';
  reason?: string;
}

/** The most watches to hold: `max`, and never more than half of the user's inotify limit when the kernel reports it. */
export function watchCap(max = DEFAULT_MAX_WATCHES, limitFile = INOTIFY_LIMIT_FILE): number {
  try {
    const n = Number.parseInt(fs.readFileSync(limitFile, 'utf8'), 10);
    if (Number.isFinite(n) && n > 0) return Math.max(1, Math.min(max, Math.floor(n / 2)));
  } catch {
    // Not Linux, or /proc is unreadable.
  }
  return max;
}

export interface FolderWatcherOptions {
  root: string;
  /** A vault-relative path that may have changed, with the names as they are on disk. */
  onDirty(rel: string): void;
  /** The on-disk spelling of a folder given by its NFC path; defaults to the path itself. */
  toDisk?(rel: string): string;
  onStatus(status: FolderWatchStatus): void;
  maxWatches: number;
  watchFn?: WatchFn;
  log?(message: string): void;
}

const isLimit = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOSPC' || (e as NodeJS.ErrnoException)?.code === 'EMFILE';

/**
 * One non-recursive `fs.watch` per folder. Node's recursive watch on Linux walks the whole tree
 * synchronously, takes an inotify watch for every file and hidden folder, and swallows ENOSPC, so the
 * server watches folders only and tells the caller which ones it could not cover.
 */
export class FolderWatcher {
  private watchers = new Map<string, fs.FSWatcher>();
  private unwatched = 0;
  private limitReason: string | null = null;
  private last: string | null = null;
  private closed = false;
  private readonly watchFn: WatchFn;

  constructor(private o: FolderWatcherOptions) {
    this.watchFn = o.watchFn ?? ((p, opts, l) => fs.watch(p, opts, l));
  }

  get count(): number {
    return this.watchers.size;
  }

  /** Makes the watched set equal to `folders` (vault-relative, '' is the root), within the cap. */
  sync(folders: Iterable<string>): void {
    if (this.closed) return;
    const want = new Set(folders);
    want.add('');
    for (const [rel, w] of this.watchers) {
      if (want.has(rel)) continue;
      w.close();
      this.watchers.delete(rel);
    }
    this.unwatched = 0;
    // Each sync tries again, so a limit that was lifted is noticed.
    this.limitReason = null;
    // Shallow folders first, so a cap leaves the deep ones to the periodic scan.
    for (const rel of [...want].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))) {
      if (this.watchers.has(rel)) continue;
      if (this.limitReason || this.watchers.size >= this.o.maxWatches) {
        this.unwatched++;
        continue;
      }
      this.add(rel);
    }
    this.report();
  }

  close(): void {
    this.closed = true;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
  }

  private add(rel: string): void {
    const disk = this.o.toDisk?.(rel) ?? rel;
    const abs = path.join(this.o.root, disk);
    try {
      const w = this.watchFn(abs, { persistent: false }, (_type, filename) => {
        if (this.closed || !filename) return;
        const child = disk ? `${disk}/${filename.toString()}` : filename.toString();
        if (isHiddenPath(child) && child !== KEYBINDINGS_PATH) return;
        this.o.onDirty(child);
      });
      w.on('error', (e) => {
        if (this.closed) return;
        w.close();
        if (this.watchers.get(rel) === w) this.watchers.delete(rel);
        if (isLimit(e)) this.limitReason = `${(e as NodeJS.ErrnoException).code}: the system limit on watches was reached`;
        else this.o.log?.(`watch of ${rel || '.'} failed: ${(e as Error).message}`);
        this.unwatched++;
        this.report();
        // The folder may have changed unseen; the caller checks it.
        this.o.onDirty(disk);
      });
      this.watchers.set(rel, w);
    } catch (e) {
      if (isLimit(e)) {
        this.limitReason = `${(e as NodeJS.ErrnoException).code}: the system limit on watches was reached`;
        this.unwatched++;
      } else this.o.log?.(`watch of ${rel || '.'} failed: ${(e as Error).message}`);
    }
  }

  private report(): void {
    let status: FolderWatchStatus = { state: 'ok' };
    if (this.limitReason) status = { state: 'degraded', reason: `${this.limitReason}; ${this.unwatched} folders are not watched` };
    else if (this.unwatched) status = { state: 'degraded', reason: `watch limit of ${this.o.maxWatches} folders reached; ${this.unwatched} folders are not watched` };
    const key = `${status.state}:${status.reason ?? ''}`;
    if (key === this.last) return;
    this.last = key;
    this.o.onStatus(status);
  }
}
