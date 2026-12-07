import fs from 'node:fs';
import path from 'node:path';
import type { FileStat, FsEvent } from '../src/core/fs/VaultFS';
import { listAll, toFileStat } from '../electron/fsOps';
import { watchVault, type WatchStatus } from '../electron/watcher';
import type { WatchStatusInfo } from '../electron/remote/protocol';

/** The one dot path the watcher reports; the scan checks it too so both sources agree. */
const KEYBINDINGS_PATH = '.tessera/keybindings.json';
const BATCH = 2000;

export interface MonitorOptions {
  /** Real path of the vault folder. */
  root: string;
  emit(events: FsEvent[]): void;
  onStatus(status: WatchStatusInfo): void;
  reconcileMs: number;
  /** False skips `fs.watch` and relies on reconcile scans alone. */
  watcher: boolean;
  debounceMs?: number;
  log?(message: string): void;
}

const same = (a: FileStat, b: FileStat) => a.type === b.type && a.mtime === b.mtime && a.size === b.size;

/**
 * Change detection for a remote vault: `watchVault` is the fast path, and a full scan every
 * `reconcileMs` catches what it drops (Linux recursive watches lose events and stop at the inotify
 * limit). Both sources go through one snapshot, so a change seen by both is reported once.
 */
export class VaultMonitor {
  private snapshot = new Map<string, FileStat>();
  private stopWatcher: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private scanning: Promise<void> = Promise.resolve();
  private stopped = false;
  status: WatchStatusInfo = { state: 'off' };
  /** The status apart from a failed scan, restored when scans work again. */
  private base: WatchStatusInfo = { state: 'off' };

  constructor(private o: MonitorOptions) {}

  async start(): Promise<WatchStatusInfo> {
    for (const e of await listAll(this.o.root)) this.snapshot.set(e.path, e.stat);
    const kb = await this.statRel(KEYBINDINGS_PATH);
    if (kb) this.snapshot.set(KEYBINDINGS_PATH, kb);
    if (this.stopped) return this.status;
    if (this.o.watcher) {
      this.stopWatcher = watchVault(this.o.root, (evs) => this.fromWatcher(evs), this.o.debounceMs, this.snapshot.keys(), (s) => this.watcherStatus(s));
    } else this.setStatus({ state: 'degraded', reason: `watcher disabled; polling every ${this.o.reconcileMs} ms` });
    this.timer = setInterval(() => void this.rescan(), this.o.reconcileMs);
    this.timer.unref?.();
    return this.status;
  }

  stop(): void {
    this.stopped = true;
    this.stopWatcher?.();
    this.stopWatcher = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.status = { state: 'off' };
  }

  /** Runs a full scan after any scan already running; resolves once its events are emitted. */
  rescan(): Promise<void> {
    const next = this.scanning.then(() => this.scan());
    this.scanning = next.catch(() => {});
    return next;
  }

  private setStatus(s: WatchStatusInfo, scanFailure = false): void {
    if (!scanFailure) this.base = s;
    if (s.state === this.status.state && s.reason === this.status.reason) return;
    this.status = s;
    this.o.onStatus(s);
  }

  private watcherStatus(s: WatchStatus): void {
    if (this.stopped) return;
    if (s.state === 'ok') return this.setStatus({ state: 'ok' });
    // Without a working watcher the scans still deliver every change, only later.
    this.setStatus({ state: 'degraded', reason: `${s.reason ?? 'watcher failed'}; polling every ${this.o.reconcileMs} ms` });
    this.o.log?.(`watcher ${s.state}: ${s.reason}`);
    void this.rescan();
  }

  private async statRel(rel: string): Promise<FileStat | null> {
    try {
      return toFileStat(await fs.promises.stat(path.join(this.o.root, rel)));
    } catch {
      return null;
    }
  }

  /** Compares one path's current state with the snapshot and records the event, if any. */
  private classify(rel: string, now: FileStat | null, out: FsEvent[]): void {
    const prev = this.snapshot.get(rel);
    if (!now) {
      if (prev) {
        this.snapshot.delete(rel);
        out.push({ type: 'delete', path: rel });
      }
      return;
    }
    if (prev && same(prev, now)) return;
    this.snapshot.set(rel, now);
    out.push({ type: prev ? 'modify' : 'create', path: rel, stat: now });
  }

  private send(events: FsEvent[]): void {
    if (this.stopped) return;
    for (let i = 0; i < events.length; i += BATCH) this.o.emit(events.slice(i, i + BATCH));
  }

  private fromWatcher(evs: FsEvent[]): void {
    const out: FsEvent[] = [];
    for (const e of evs) this.classify(e.path, e.type === 'delete' ? null : e.stat, out);
    this.send(out);
  }

  private async scan(): Promise<void> {
    if (this.stopped) return;
    let listing: Map<string, FileStat>;
    try {
      const st = await fs.promises.stat(this.o.root);
      if (!st.isDirectory()) throw new Error(`ENOTDIR: ${this.o.root}`);
      listing = new Map((await listAll(this.o.root)).map((e) => [e.path, e.stat]));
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
    const out: FsEvent[] = [];
    for (let i = 0; i < suspects.length; i++) {
      if (this.stopped) return;
      this.classify(suspects[i], await this.statRel(suspects[i]), out);
    }
    this.send(out);
    if (this.status !== this.base) this.setStatus(this.base);
  }
}
