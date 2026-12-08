import fs from 'node:fs';
import path from 'node:path';
import type { FileStat, FsEvent } from '../src/core/fs/VaultFS';
import { listAllDisk, toFileStat } from '../electron/fsOps';
import { watchVault, type WatchStatus } from '../electron/watcher';
import type { WatchStatusInfo } from '../electron/remote/protocol';
import { FolderWatcher, watchCap, type WatchFn } from './folderWatcher';

/** The one dot path the watcher reports; the scan checks it too so both sources agree. */
const KEYBINDINGS_PATH = '.tessera/keybindings.json';
const BATCH = 2000;
/** Encoded bytes per `events` message; far below the 1 MiB inline limit of a frame. */
const BATCH_BYTES = 256 * 1024;
const MAX_WATCHES = 8192;
const DEBOUNCE_MS = 100;
/** How often the vault folder itself is checked; a watch on a folder says little when that folder is deleted or moved. */
const ROOT_CHECK_MS = 2000;

/** `recursive` is one recursive `fs.watch` (macOS); `folders` is one non-recursive watch per folder (Linux). */
export type WatchStrategy = 'recursive' | 'folders';

export const defaultStrategy = (): WatchStrategy => (process.platform === 'linux' ? 'folders' : 'recursive');

export interface MonitorOptions {
  /** Real path of the vault folder. */
  root: string;
  /** Sends one batch. Returning false or throwing means it was not sent; the monitor then keeps its snapshot as it was. */
  emit(events: FsEvent[]): boolean | void;
  onStatus(status: WatchStatusInfo): void;
  /** Called when an event had to be dropped, so the client lists the vault again. */
  resync?(): void;
  reconcileMs: number;
  /** False skips `fs.watch` and relies on reconcile scans alone. */
  watcher: boolean;
  debounceMs?: number;
  log?(message: string): void;
  strategy?: WatchStrategy;
  /** Cap on folder watches for the `folders` strategy; default 8192, and at most half of the kernel's inotify limit. */
  maxWatches?: number;
  /** Replaces `fs.watch` for the `folders` strategy (tests). */
  watchFn?: WatchFn;
  maxBatchBytes?: number;
  maxBatchEvents?: number;
  rootCheckMs?: number;
}

const same = (a: FileStat, b: FileStat) => a.type === b.type && a.mtime === b.mtime && a.size === b.size;

/** One path's change, with the snapshot entry to store once the event was sent. */
interface Change {
  ev: FsEvent;
  rel: string;
  next: FileStat | null;
  /** The path is or was a folder, so the set of watched folders may change. */
  folder: boolean;
}

/**
 * Change detection for a remote vault. Events come from a watcher (recursive, or one watch per folder
 * on Linux) and a full scan every `reconcileMs` catches what it drops or could not watch. Both go
 * through one snapshot, so a change seen by both is reported once. A change enters the snapshot only
 * after its event was sent, so a failed send is reported again by the next scan.
 *
 * The vault folder can be deleted, moved or unmounted while the session runs. The monitor then reports
 * the status `missing`, sends no delete events and keeps its snapshot, so the client keeps its copy and
 * a folder that comes back is reported as the differences from before.
 */
export class VaultMonitor {
  private snapshot = new Map<string, FileStat>();
  private stopWatcher: (() => void) | null = null;
  private folderWatcher: FolderWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private dirty = new Set<string>();
  /** NFC path to the on-disk path, kept only where they differ (NFD names on Linux). */
  private disk = new Map<string, string>();
  private dirtyTimer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private foldersDirty = true;
  private stopped = false;
  private missing = false;
  /** Device and inode of the vault folder; a change means another folder took its path. */
  private rootId: string | null = null;
  private rootTimer: NodeJS.Timeout | null = null;
  private rootChecks: Promise<unknown> = Promise.resolve();
  /** False until `start` has made the first watches, so an early root check cannot make a second set. */
  private started = false;
  status: WatchStatusInfo = { state: 'off' };
  /** The status apart from a failed scan, restored when scans work again. */
  private base: WatchStatusInfo = { state: 'off' };

  constructor(private o: MonitorOptions) {}

  get watchCount(): number {
    return this.folderWatcher?.count ?? 0;
  }

  async start(): Promise<WatchStatusInfo> {
    for (const e of await listAllDisk(this.o.root)) {
      this.snapshot.set(e.path, e.stat);
      if (e.disk !== e.path) this.disk.set(e.path, e.disk);
    }
    const kb = await this.statRel(KEYBINDINGS_PATH);
    if (kb) this.snapshot.set(KEYBINDINGS_PATH, kb);
    const id = await this.rootIdentity();
    if (this.stopped) return this.status;
    this.rootId = id === 'missing' || id === 'unknown' ? null : id;
    await this.startWatchers();
    if (this.stopped) return this.status;
    this.started = true;
    this.timer = setInterval(() => this.tick(), this.o.reconcileMs);
    this.timer.unref?.();
    this.rootTimer = setInterval(() => void this.rootTick(), this.o.rootCheckMs ?? ROOT_CHECK_MS);
    this.rootTimer.unref?.();
    return this.status;
  }

  private async startWatchers(): Promise<void> {
    if (!this.o.watcher) this.setStatus({ state: 'degraded', reason: `watcher disabled; polling every ${this.o.reconcileMs} ms` });
    else if ((this.o.strategy ?? defaultStrategy()) === 'folders') {
      this.folderWatcher = new FolderWatcher({
        root: this.o.root,
        onDirty: (rel) => this.markDirty(rel),
        toDisk: (rel) => this.diskOf(rel),
        onStatus: (s) => this.watcherStatus(s),
        maxWatches: watchCap(this.o.maxWatches ?? MAX_WATCHES),
        watchFn: this.o.watchFn,
        log: this.o.log,
      });
      this.foldersDirty = true;
      await this.syncFolders();
    } else {
      this.stopWatcher = watchVault(this.o.root, (evs) => this.fromWatcher(evs), this.o.debounceMs, this.snapshot.keys(), (s) => this.watcherStatus(s));
    }
  }

  private stopWatchers(): void {
    this.stopWatcher?.();
    this.stopWatcher = null;
    this.folderWatcher?.close();
    this.folderWatcher = null;
  }

  /** Device and inode of the vault folder, `missing` when it is not there, `unknown` when the check itself failed. */
  private async rootIdentity(): Promise<string> {
    try {
      const s = await fs.promises.stat(this.o.root);
      return s.isDirectory() ? `${s.dev}:${s.ino}` : 'missing';
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      // A passing error (a network file system that stalls) says nothing about the folder.
      this.o.log?.(`could not check the vault folder: ${(e as Error).message}`);
      return 'unknown';
    }
  }

  /**
   * Looks at the vault folder itself. `missing`: it is not there, and the status says so. `back`: it
   * returned, or another folder now has its path; the watches were made again and the caller scans.
   */
  checkRoot(): Promise<'same' | 'missing' | 'back'> {
    const run = async (): Promise<'same' | 'missing' | 'back'> => {
      if (this.stopped || !this.started) return 'same';
      const id = await this.rootIdentity();
      if (this.stopped || id === 'unknown') return this.missing ? 'missing' : 'same';
      if (id === 'missing') {
        if (!this.missing) {
          this.missing = true;
          this.stopWatchers();
          this.o.log?.('the vault folder is missing');
          this.setStatus({ state: 'failed', missing: true, reason: `The vault folder does not exist on the server: ${this.o.root}` });
        }
        return 'missing';
      }
      if (!this.missing && id === this.rootId) return 'same';
      this.o.log?.(this.missing ? 'the vault folder is back' : 'another folder took the path of the vault folder');
      this.missing = false;
      this.rootId = id;
      this.stopWatchers();
      await this.startWatchers();
      if (this.status.missing) this.setStatus({ state: 'ok' });
      return 'back';
    };
    const next = this.rootChecks.then(run, run);
    this.rootChecks = next.catch(() => {});
    return next;
  }

  /** Sends the status again after a look at the vault folder, for a client that may hold another one. */
  async announce(): Promise<void> {
    await this.checkRoot().catch(() => {});
    if (this.stopped) return;
    try {
      this.o.onStatus(this.status);
    } catch (e) {
      this.o.log?.(`status not sent: ${(e as Error).message}`);
    }
  }

  /**
   * True when the vault folder is where it was. Called after a round of listing and stats and before its
   * events are sent: paths that stopped resolving because the folder left must never be reported as deleted.
   */
  private async steady(): Promise<boolean> {
    const root = await this.checkRoot();
    if (root === 'back') void this.rescan();
    return root === 'same' && !this.stopped;
  }

  private async rootTick(): Promise<void> {
    try {
      if ((await this.checkRoot()) === 'back') void this.rescan();
    } catch (e) {
      this.o.log?.(`root check failed: ${(e as Error).message}`);
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopWatchers();
    if (this.rootTimer) clearInterval(this.rootTimer);
    this.rootTimer = null;
    if (this.dirtyTimer) clearTimeout(this.dirtyTimer);
    this.dirtyTimer = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.status = { state: 'off' };
  }

  /**
   * Runs a full scan that starts after this call and resolves once its events are sent. At most one
   * scan runs and one waits, however many callers ask, so slow scans never pile up.
   */
  rescan(): Promise<void> {
    if (this.queued) return this.queued;
    if (!this.running) return this.runScan();
    const next = this.running.then(() => {
      this.queued = null;
      return this.runScan();
    });
    this.queued = next;
    return next;
  }

  private tick(): void {
    if (this.running || this.queued) return;
    void this.rescan();
  }

  private runScan(): Promise<void> {
    const p: Promise<void> = this.scan()
      .catch((e) => this.o.log?.(`scan failed: ${(e as Error).message}`))
      .finally(() => {
        if (this.running === p) this.running = null;
      });
    this.running = p;
    return p;
  }

  private setStatus(s: WatchStatusInfo, scanFailure = false): void {
    if (!scanFailure) this.base = s;
    if (s.state === this.status.state && s.reason === this.status.reason && !!s.missing === !!this.status.missing) return;
    this.status = s;
    try {
      this.o.onStatus(s);
    } catch (e) {
      this.o.log?.(`status not sent: ${(e as Error).message}`);
    }
  }

  private watcherStatus(s: WatchStatus): void {
    if (this.stopped || this.missing) return;
    if (s.state === 'ok') return this.setStatus({ state: 'ok' });
    // Without a working watcher the scans still deliver every change, only later.
    this.setStatus({ state: 'degraded', reason: `${s.reason ?? 'watcher failed'}; polling every ${this.o.reconcileMs} ms` });
    this.o.log?.(`watcher ${s.state}: ${s.reason}`);
    this.tick();
  }

  private diskOf(rel: string): string {
    return this.disk.get(rel) ?? rel;
  }

  /** Stats an NFC path; the exact name goes first, then the spelling on disk. */
  private async statRel(rel: string): Promise<FileStat | null> {
    const disk = this.disk.get(rel);
    for (const name of disk ? [rel, disk] : [rel]) {
      try {
        return toFileStat(await fs.promises.stat(path.join(this.o.root, name)));
      } catch {
        // Try the next spelling.
      }
    }
    return null;
  }

  /**
   * Compares one path's current state with the snapshot (and with `pending`, what this round already
   * decided) and records the event, if any. Nothing is stored yet.
   */
  private plan(rel: string, now: FileStat | null, pending: Map<string, FileStat | null>, out: Change[]): void {
    const prev = pending.has(rel) ? pending.get(rel) : this.snapshot.get(rel);
    if (!now) {
      if (!prev) return;
      pending.set(rel, null);
      out.push({ ev: { type: 'delete', path: rel }, rel, next: null, folder: prev.type === 'folder' });
      // A folder that went away takes its contents with it, and nothing watched them separately.
      if (prev.type === 'folder') {
        const prefix = `${rel}/`;
        for (const k of this.snapshot.keys()) {
          if (k.startsWith(prefix) && pending.get(k) !== null) {
            pending.set(k, null);
            out.push({ ev: { type: 'delete', path: k }, rel: k, next: null, folder: this.snapshot.get(k)?.type === 'folder' });
          }
        }
      }
      return;
    }
    if (prev && same(prev, now)) return;
    pending.set(rel, now);
    out.push({ ev: { type: prev ? 'modify' : 'create', path: rel, stat: now }, rel, next: now, folder: now.type === 'folder' || prev?.type === 'folder' });
  }

  /**
   * Sends changes in batches bounded by count and encoded size, and stores each batch in the snapshot
   * once it was sent. Returns false when a batch failed; the rest stays unsent and unstored, so a later
   * scan reports it. An event too large for any batch is dropped, stored, and the client told to resync.
   */
  private publish(changes: Change[]): boolean {
    if (this.stopped || !changes.length) return true;
    const maxBytes = this.o.maxBatchBytes ?? BATCH_BYTES;
    const maxEvents = this.o.maxBatchEvents ?? BATCH;
    let batch: Change[] = [];
    let bytes = 0;
    let resync = false;
    const store = (c: Change) => {
      if (c.next) this.snapshot.set(c.rel, c.next);
      else this.snapshot.delete(c.rel);
      if (c.folder) this.foldersDirty = true;
    };
    const send = (): boolean => {
      if (!batch.length) return true;
      const b = batch;
      batch = [];
      bytes = 0;
      let ok: boolean;
      try {
        ok = this.o.emit(b.map((c) => c.ev)) !== false;
      } catch (e) {
        this.o.log?.(`events not sent: ${(e as Error).message}`);
        ok = false;
      }
      if (!ok) return false;
      for (const c of b) store(c);
      return true;
    };
    let ok = true;
    for (const c of changes) {
      const size = Buffer.byteLength(JSON.stringify(c.ev)) + 1;
      if (size > maxBytes) {
        this.o.log?.(`dropped an event of ${size} bytes for a path of ${c.rel.length} characters`);
        store(c);
        resync = true;
        continue;
      }
      if (batch.length >= maxEvents || bytes + size > maxBytes) {
        if (!send()) {
          ok = false;
          break;
        }
      }
      batch.push(c);
      bytes += size;
    }
    if (ok) ok = send();
    else this.o.log?.('events not sent; the next scan reports them again');
    if (resync) {
      try {
        this.o.resync?.();
      } catch (e) {
        this.o.log?.(`resync not sent: ${(e as Error).message}`);
      }
    }
    return ok;
  }

  private fromWatcher(evs: FsEvent[]): void {
    void this.steady().then((ok) => ok && this.fromWatcherNow(evs)).catch((e) => this.o.log?.(`watch events not handled: ${(e as Error).message}`));
  }

  private fromWatcherNow(evs: FsEvent[]): void {
    const out: Change[] = [];
    const pending = new Map<string, FileStat | null>();
    for (const e of evs) this.plan(e.path, e.type === 'delete' ? null : e.stat, pending, out);
    this.publish(out);
    // A folder moved into the vault arrives as one event; its contents are read now.
    const folders = out.filter((c) => c.next?.type === 'folder' && c.ev.type === 'create').map((c) => c.rel);
    if (folders.length) {
      void (async () => {
        for (const rel of folders) await this.adopt(rel);
      })().catch((e) => this.o.log?.(`adopt failed: ${(e as Error).message}`));
    }
  }

  // ---- one watch per folder ------------------------------------------------------------------

  private markDirty(onDisk: string): void {
    if (this.stopped) return;
    const rel = onDisk.normalize('NFC');
    if (rel !== onDisk) this.disk.set(rel, onDisk);
    this.dirty.add(rel);
    if (this.dirtyTimer) clearTimeout(this.dirtyTimer);
    this.dirtyTimer = setTimeout(() => {
      this.dirtyTimer = null;
      this.flushDirty().catch((e) => this.o.log?.(`flush failed: ${(e as Error).message}`));
    }, this.o.debounceMs ?? DEBOUNCE_MS);
    this.dirtyTimer.unref?.();
  }

  private async flushDirty(): Promise<void> {
    // A deleted or moved vault folder shows up here as a burst of paths that no longer resolve.
    const root = await this.checkRoot();
    if (root === 'back') void this.rescan();
    if (root !== 'same') return void this.dirty.clear();
    const paths = [...this.dirty];
    this.dirty.clear();
    const stats: [string, FileStat | null][] = [];
    for (const rel of paths) stats.push([rel, await this.statRel(rel)]);
    if (!(await this.steady())) return;
    const out: Change[] = [];
    const pending = new Map<string, FileStat | null>();
    for (const [rel, now] of stats) this.plan(rel, now, pending, out);
    this.publish(out);
    // A folder made with contents (mkdir -p, a moved tree) was not watched yet, so its files are read now.
    for (const c of out) if (c.next?.type === 'folder' && c.ev.type === 'create') await this.adopt(c.rel);
    await this.syncFolders();
  }

  private async adopt(rel: string): Promise<void> {
    if (this.stopped) return;
    const out: Change[] = [];
    const pending = new Map<string, FileStat | null>();
    const base = this.diskOf(rel);
    const entries = await listAllDisk(path.join(this.o.root, base));
    if (!(await this.steady())) return;
    for (const e of entries) {
      const child = `${rel}/${e.path}`;
      if (e.disk !== e.path || base !== rel) this.disk.set(child, `${base}/${e.disk}`);
      this.plan(child, e.stat, pending, out);
    }
    this.publish(out);
  }

  private async syncFolders(): Promise<void> {
    const w = this.folderWatcher;
    if (!w || this.stopped || !this.foldersDirty) return;
    this.foldersDirty = false;
    const folders: string[] = [];
    for (const [rel, st] of this.snapshot) if (st.type === 'folder') folders.push(rel);
    if ((await this.statRel('.tessera'))?.type === 'folder') folders.push('.tessera');
    if (!this.stopped) w.sync(folders);
  }

  // ---- reconcile -----------------------------------------------------------------------------

  private async scan(): Promise<void> {
    if (this.stopped || (await this.checkRoot()) === 'missing') return;
    let listing: Map<string, FileStat>;
    try {
      const entries = await listAllDisk(this.o.root);
      listing = new Map(entries.map((e) => [e.path, e.stat]));
      this.disk = new Map(entries.filter((e) => e.disk !== e.path).map((e) => [e.path, e.disk]));
    } catch (e) {
      this.setStatus({ state: 'failed', reason: `vault folder unreadable: ${(e as Error).message}` }, true);
      return;
    }
    const kb = await this.statRel(KEYBINDINGS_PATH);
    if (kb) listing.set(KEYBINDINGS_PATH, kb);
    const suspects: string[] = [];
    for (const [rel, st] of listing) {
      const prev = this.snapshot.get(rel);
      if (!prev || !same(prev, st)) suspects.push(rel);
    }
    for (const rel of this.snapshot.keys()) if (!listing.has(rel)) suspects.push(rel);
    // The listing can be older than a watcher event handled meanwhile, so each suspect is stat'ed again.
    const stats: [string, FileStat | null][] = [];
    for (const rel of suspects) {
      if (this.stopped) return;
      stats.push([rel, await this.statRel(rel)]);
    }
    if (!(await this.steady())) return;
    const out: Change[] = [];
    const pending = new Map<string, FileStat | null>();
    for (const [rel, now] of stats) this.plan(rel, now, pending, out);
    const sent = this.publish(out);
    await this.syncFolders();
    if (sent && this.status !== this.base) this.setStatus(this.base);
  }
}
