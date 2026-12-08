/**
 * Owns the remote vault connections of Electron main: one `RemoteConnection` per remote vault,
 * shared by every window that shows it, plus the local text cache, the offline answers, the
 * per-window conflict records and the config write-behind. Node-only: everything from Electron
 * (window messaging, paths) is injected, so the class runs under Vitest.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DirEntry, FileStat, FsEvent } from '../../src/core/fs/VaultFS';
import type { RemoteDirListing, RemoteVaultStatus } from '../../src/platform/tesseraNative';
import { GitError } from '../git/errors';
import { isHiddenPath } from '../pathGuards';
import { RemoteConnection, RemoteStartError, type RemoteConnectionOptions, type SpawnFn } from './connection';
import { sshConfigHosts } from './sshConfig';
import { ErrorCode, errorCode, isGitMethod, RemoteError, type StatMatch, type WatchStatusInfo, type WriteMatch } from './protocol';
import { isDirEntry, isFileStat, isSafeVaultPath, sha256, TextCache, writeFileAtomic } from './textCache';

/** The parts of `RemoteConnection` the manager uses; tests can hand in a fake. */
export type RemoteConn = Pick<
  RemoteConnection,
  | 'state' | 'lastError' | 'serverHello' | 'stderrLines' | 'open' | 'reconnectNow' | 'close'
  | 'onState' | 'onReconnected' | 'onFsEvents' | 'onGitChange' | 'onWatchStatus'
  | 'serverInfo' | 'listDirs' | 'listAll' | 'list' | 'stat' | 'readText' | 'readTextMany' | 'readBinary' | 'readStream'
  | 'write' | 'mkdir' | 'rename' | 'remove' | 'rescan' | 'git'
>;

export interface RemoteVaultSpec {
  id: string;
  host: string;
  path: string;
  nodePath?: string;
}

export interface RemoteVaultsOptions {
  /** `<userData>/remote-cache`; each vault gets a folder named by its id. */
  cacheDir: string;
  bundlePath: string;
  appVersion: string;
  /** The remote record of a vault id, or null when the id is unknown or local. */
  vault(id: string): RemoteVaultSpec | null;
  /** Delivers a message to one window (web contents id); a closed window must be ignored. */
  send(webContentsId: number, channel: string, ...args: unknown[]): void;
  /** Replaces `ssh` (see `localShellSpawn`). */
  spawn?: SpawnFn;
  /** Builds a connection; defaults to `new RemoteConnection`. */
  connect?(o: RemoteConnectionOptions): RemoteConn;
  /** Extra connection options (timers in tests). */
  connectionOptions?: Partial<RemoteConnectionOptions>;
  cacheCapBytes?: number;
  now?: () => number;
  persistDelayMs?: number;
  /** How long an idle browse connection stays open. */
  browseIdleMs?: number;
  /** How long a call waits for the first connection when the vault has an offline listing. */
  openWaitMs?: number;
  /** Delay before retrying a first connection that failed for a transient reason. */
  firstRetryMs?: number;
  log?(message: string): void;
}

const READ_BATCH = 250;
const READ_PARALLEL = 4;
const CONFIG_PREFIX = '.tessera/';
const KEYBINDINGS_PATH = '.tessera/keybindings.json';
const VAULT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TRANSIENT_START: readonly string[] = ['timeout', 'dns', 'refused', 'unknown'];

/** Runs the remote command with the local `sh -c` in place of `ssh`. Only for the unpackaged test seam in main. */
export const localShellSpawn: SpawnFn = (_command, args) => nodeSpawn('sh', ['-c', args[args.length - 1]], { stdio: ['pipe', 'pipe', 'pipe'] });

/** Host aliases the dialog suggests in the test seam, so a test never reads the real SSH config. */
export const TEST_SSH_HOSTS: readonly string[] = ['tessera-test-host'];

/**
 * `localShellSpawn` with a switch that plays a dropped network for end-to-end tests: `setDown(true)`
 * kills every running child and makes new ones fail as a refused `ssh` would, until `setDown(false)`.
 */
export function localShellTestLink(spawnFn: SpawnFn = localShellSpawn): { spawn: SpawnFn; setDown(down: boolean): void } {
  const children = new Set<ReturnType<SpawnFn>>();
  let down = false;
  return {
    spawn: (command, args) => {
      if (down) return nodeSpawn('sh', ['-c', 'echo "ssh: connect to host tessera-test-host port 22: Connection refused" >&2; exit 255'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const child = spawnFn(command, args);
      children.add(child);
      child.on('exit', () => children.delete(child));
      return child;
    },
    setDown(value) {
      down = value;
      if (value) for (const c of [...children]) c.kill('SIGKILL');
    },
  };
}

const isConfigPath = (p: string) => p.startsWith(CONFIG_PREFIX);
/** Paths whose changes arrive as events, so their last known stat can vouch for a cache entry. */
const isWatchedPath = (p: string) => !isHiddenPath(p) || p === KEYBINDINGS_PATH;

const offlineError = (what: string) => new Error(`${ErrorCode.EDISCONNECTED}: ${what}`);

/** Errors leave as plain `Error`s whose message starts with the code, as the local handlers' do. */
function plain(e: unknown): Error {
  if (e instanceof GitError || !(e instanceof Error)) return e instanceof Error ? e : new Error(String(e));
  if (e instanceof RemoteError) {
    const out = new Error(e.message) as Error & { code?: string };
    out.code = e.code;
    return out;
  }
  return e;
}

const isOffline = (e: unknown) => errorCode(e) === ErrorCode.EDISCONNECTED;

/**
 * Normalizes a renderer path the way `resolveInside` reads it: either separator, `.` and empty
 * segments dropped, `..` resolved. Throws like `resolveInside` for NUL bytes and escapes.
 */
export function normalizeVaultPath(v: unknown, what = 'path'): string {
  if (typeof v !== 'string') throw new TypeError(`${what} must be a string`);
  if (v.includes('\0')) throw new Error('EINVAL: bad path');
  const out: string[] = [];
  for (const s of v.split(/[\\/]/)) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (!out.length) throw new Error(`EACCES: path escapes vault: ${v}`);
      out.pop();
    } else out.push(s);
  }
  return out.join('/');
}

/** `Host` aliases of an SSH config file; a missing or unreadable file gives none. Nothing else is read out. */
export async function readSshConfigHosts(file: string): Promise<string[]> {
  try {
    return sshConfigHosts(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return [];
  }
}

/** The JSON a failed browse or add carries in its message, for the dialog. */
export function describeRemoteError(e: unknown): string {
  if (e instanceof RemoteStartError) return JSON.stringify({ kind: e.kind, message: e.message, stderr: e.stderr });
  const err = e as Error;
  return JSON.stringify({ kind: errorCode(e) === ErrorCode.EIO ? 'unknown' : errorCode(e), message: err?.message ?? String(e), stderr: '' });
}

/**
 * The `expect` of a renderer write (`WriteTextOptions`), checked because it comes over IPC. Undefined
 * when absent; anything malformed throws, so a caller bug never falls back to the implicit record.
 */
export function writeExpectation(opts: unknown): WriteMatch | undefined {
  if (opts === undefined || opts === null) return undefined;
  if (typeof opts !== 'object') throw new Error('EINVAL: write options must be an object');
  const e = (opts as { expect?: unknown }).expect;
  if (e === undefined) return undefined;
  const o = e as { hash?: unknown; absent?: unknown } | null;
  if (o && typeof o === 'object' && Object.keys(o).length === 1) {
    if (o.absent === true) return { absent: true };
    if (typeof o.hash === 'string' && /^[0-9a-f]{64}$/.test(o.hash)) return { hash: o.hash };
  }
  throw new Error('EINVAL: expect must be { hash: <SHA-256 hex> } or { absent: true }');
}

/** Stands in for a record after a conflict: it matches no file, so the window must read again before it writes. */
const CONFLICTED: StatMatch = { mtime: 0, size: Number.MAX_SAFE_INTEGER, hash: '0'.repeat(64) };

const synthetic = (text: string, at: number): FileStat => ({ type: 'file', size: Buffer.byteLength(text, 'utf8'), mtime: at, ctime: at });

interface Pending {
  path: string;
  content: string;
  at: number;
}

class Vault {
  conn: RemoteConn;
  cache: TextCache;
  /** First connection attempt; calls wait for it. Null once it settled. */
  opening: Promise<void> | null = null;
  /** Stats of watched paths from listings, events, reads and writes. */
  known = new Map<string, FileStat>();
  /** True while `known` is backed by this connection's listing and its events. */
  fresh = false;
  /** A listing went out to a renderer in this session, so reconnects must send the differences. */
  given = false;
  /** Paths that `readTextMany` answered null for while offline; re-announced after the connection returns. */
  missedOffline = new Set<string>();
  pending = new Map<string, Pending>();
  configChain: Promise<unknown> = Promise.resolve();
  users = new Set<number>();
  /** Windows that have received a listing of this vault, so they hold a copy of it. */
  listed = new Set<number>();
  watchers = new Set<number>();
  gitWatchers = new Map<number, () => void>();
  gitOff: (() => void) | null = null;
  // Per window, the stat and hash of the text last delivered to it or written by it, per path. A
  // write from that window sends it as `ifMatch`, so the server refuses to replace text the window
  // never saw; records of different windows never mix.
  records = new Map<number, Map<string, StatMatch>>();
  watch: WatchStatusInfo | undefined;
  server: RemoteVaultStatus['server'];
  roundTripMs: number | undefined;
  retryTimer: NodeJS.Timeout | null = null;
  offs: (() => void)[] = [];
  closed = false;

  constructor(readonly spec: RemoteVaultSpec, readonly dir: string, conn: RemoteConn, cache: TextCache) {
    this.conn = conn;
    this.cache = cache;
  }

  record(win: number, p: string, m: StatMatch): void {
    let r = this.records.get(win);
    if (!r) this.records.set(win, (r = new Map()));
    r.set(p, { mtime: m.mtime, size: m.size, hash: m.hash });
  }

  forgetTree(p: string): void {
    const prefix = `${p}/`;
    const hit = (k: string) => k === p || k.startsWith(prefix);
    for (const k of [...this.known.keys()]) if (hit(k)) this.known.delete(k);
    for (const r of this.records.values()) for (const k of [...r.keys()]) if (hit(k)) r.delete(k);
    this.cache.dropTree(p);
  }

  listing(): DirEntry[] {
    const out: DirEntry[] = [];
    for (const [p, stat] of this.known) if (!isHiddenPath(p)) out.push({ path: p, stat: { ...stat } });
    return out;
  }
}

interface Browse {
  conn: RemoteConn;
  opening: Promise<void>;
  timer: NodeJS.Timeout | null;
}

export class RemoteVaults {
  private vaults = new Map<string, Vault>();
  private browsers = new Map<string, Browse>();
  private statusSubs = new Set<(id: string, status: RemoteVaultStatus) => void>();
  /** Vaults the user chose to open from their offline copy while the folder is missing on the server. */
  private offlineOk = new Set<string>();
  private readonly now: () => number;

  constructor(private o: RemoteVaultsOptions) {
    this.now = o.now ?? Date.now;
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  private log(msg: string): void {
    this.o.log?.(msg);
  }

  private vaultDir(id: string): string {
    if (!VAULT_ID.test(id)) throw new Error('EINVAL: bad vault id');
    return path.join(this.o.cacheDir, id);
  }

  private newConnection(host: string, root: string | null, nodePath?: string): RemoteConn {
    const opts: RemoteConnectionOptions = {
      host,
      root,
      bundlePath: this.o.bundlePath,
      appVersion: this.o.appVersion,
      nodePath,
      spawn: this.o.spawn,
      log: (m) => this.log(`[${host}] ${m}`),
      ...this.o.connectionOptions,
    };
    return this.o.connect ? this.o.connect(opts) : new RemoteConnection(opts);
  }

  /** The open vault for an id, opening its connection on first use. */
  private get(id: string): Vault {
    const existing = this.vaults.get(id);
    if (existing) return existing;
    const spec = this.o.vault(id);
    if (!spec) throw new Error('ENOENT: unknown remote vault');
    const dir = this.vaultDir(id);
    const conn = this.newConnection(spec.host, spec.path, spec.nodePath);
    const cache = new TextCache({ dir, capBytes: this.o.cacheCapBytes, now: this.now, persistDelayMs: this.o.persistDelayMs, log: (m) => this.log(m) });
    const v = new Vault(spec, dir, conn, cache);
    this.vaults.set(id, v);
    this.loadPending(v);
    v.offs.push(
      conn.onState((s) => {
        if (s !== 'connected') v.fresh = false;
        this.emitStatus(id);
      }),
      conn.onWatchStatus((s) => this.setWatch(v, s)),
      // Subscribed for the connection's lifetime so `known` follows every change, watched or not.
      conn.onFsEvents((events) => this.onEvents(v, events)),
      conn.onReconnected(() => void this.afterConnect(v)),
    );
    v.opening = conn.open().then(
      () => {
        v.opening = null;
        void this.afterConnect(v);
      },
      (e: unknown) => {
        v.opening = null;
        this.log(`[${spec.host}] could not open ${spec.path}: ${(e as Error).message}`);
        this.emitStatus(id);
        // A failed first open stays 'failed' with no retry of its own; transient failures get one kick into the backoff loop.
        if (e instanceof RemoteStartError && TRANSIENT_START.includes(e.kind) && !v.closed) {
          v.retryTimer = setTimeout(() => {
            v.retryTimer = null;
            if (!v.closed) conn.reconnectNow();
          }, this.o.firstRetryMs ?? 1000);
          v.retryTimer.unref?.();
        }
      },
    );
    this.emitStatus(id);
    return v;
  }

  /** Marks a window as using a vault and returns the vault. */
  private use(win: number, id: string): Vault {
    const v = this.get(id);
    v.users.add(win);
    return v;
  }

  /** True when connected, after waiting for a first connection still in progress. */
  private async ready(v: Vault): Promise<boolean> {
    if (v.conn.state === 'connected') return this.up(v);
    const opening = v.opening;
    if (opening) {
      const settled = opening.catch(() => {});
      // A vault opened before can start from its cache, so a slow host only delays it a little.
      if (v.cache.persistedListing()) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([settled, new Promise<void>((r) => { timer = setTimeout(r, this.o.openWaitMs ?? 5000); timer.unref?.(); })]);
        clearTimeout(timer);
      } else await settled;
    }
    return this.up(v);
  }

  private setWatch(v: Vault, s: WatchStatusInfo): void {
    const was = !!v.watch?.missing;
    v.watch = s;
    if (s.missing) v.fresh = false;
    this.emitStatus(v.spec.id);
    // The folder is back: send what waited and tell the windows what changed meanwhile.
    if (was && !s.missing) void this.afterConnect(v);
  }

  /** True when the server can serve the vault: connected, and the vault folder is there. */
  private up(v: Vault): boolean {
    return v.conn.state === 'connected' && !v.watch?.missing;
  }

  /**
   * True when the server answered that the vault folder is not there, at the start or later. Unlike
   * an unreachable host this is a definite answer, so a window opens the offline copy only by choice.
   */
  private missing(v: Vault): boolean {
    if (v.conn.state === 'connected') return !!v.watch?.missing;
    const err = v.conn.lastError;
    return v.conn.state === 'failed' && err?.kind === 'vault' && (err.code === ErrorCode.ENOENT || err.code === ErrorCode.ENOTDIR);
  }

  /** Lets windows open a vault from its offline copy while its folder is missing on the server. */
  allowOfflineCopy(id: string): void {
    this.offlineOk.add(id);
    this.emitStatus(id);
  }

  /**
   * Releases a window: from every vault, or from all but `keep` when the window switched vaults.
   * A vault no window uses any more closes its connection.
   */
  release(win: number, keep?: string): void {
    for (const [id, v] of [...this.vaults]) {
      if (id === keep || !v.users.has(win)) continue;
      v.users.delete(win);
      v.listed.delete(win);
      v.watchers.delete(win);
      v.records.delete(win);
      const stop = v.gitWatchers.get(win);
      if (stop) stop();
      if (!v.users.size) this.close(id);
    }
  }

  /** Ends a vault's connection and writes its cache index. Queued config writes stay on disk. */
  close(id: string): void {
    const v = this.vaults.get(id);
    if (!v) return;
    this.vaults.delete(id);
    v.closed = true;
    if (v.retryTimer) clearTimeout(v.retryTimer);
    for (const off of v.offs) off();
    v.gitOff?.();
    v.conn.close();
    if (v.fresh) v.cache.setListing(v.listing());
    v.cache.close();
    this.emitStatus(id);
  }

  /** Closes every connection at once, for quit. Synchronous and quick: only the cache indexes are written. */
  closeAll(): void {
    for (const id of [...this.vaults.keys()]) this.close(id);
    for (const [key, b] of [...this.browsers]) this.closeBrowse(key, b);
  }

  /** Forgets a vault: closes it and deletes its cache folder, including queued config writes. */
  removeVault(id: string): void {
    this.close(id);
    this.offlineOk.delete(id);
    fs.rmSync(this.vaultDir(id), { recursive: true, force: true });
  }

  reconnectNow(id: string): void {
    const v = this.vaults.get(id);
    if (!v) return;
    v.conn.reconnectNow();
    // With the connection up and the folder missing, a scan makes the server look for the folder at once.
    // Its own status is then read back, because the missing state can come from a failed call alone.
    if (v.conn.state === 'connected' && v.watch?.missing) {
      void v.conn
        .rescan()
        .then(() => v.conn.serverInfo())
        .then((info) => !v.closed && v.watch?.missing && this.setWatch(v, info.watch))
        .catch(() => {});
    }
  }

  /** For wake from sleep and a returning network. */
  reconnectAll(): void {
    for (const v of this.vaults.values()) v.conn.reconnectNow();
  }

  isOpen(id: string): boolean {
    return this.vaults.has(id);
  }

  /** Vaults with a connection, connected or not. A status event follows every change. */
  get openCount(): number {
    return this.vaults.size;
  }

  /** The windows that use a vault, for status messages. */
  windowsUsing(id: string): number[] {
    return [...(this.vaults.get(id)?.users ?? [])];
  }

  /** The connection of an open vault, for the `vault://` handler; null when the vault is not open. */
  connection(id: string): RemoteConn | null {
    return this.vaults.get(id)?.conn ?? null;
  }

  /** Waits for cache writes in flight. For tests. */
  async flush(id: string): Promise<void> {
    const v = this.vaults.get(id);
    if (!v) return;
    await v.configChain.catch(() => {});
    await v.cache.flush();
  }

  // ---- status ----------------------------------------------------------------------------------

  status(id: string): RemoteVaultStatus {
    const v = this.vaults.get(id);
    if (!v) return { state: 'offline', pending: this.pendingOnDisk(id), stderr: [] };
    const out: RemoteVaultStatus = { state: v.conn.state, pending: v.pending.size, stderr: v.conn.stderrLines() };
    const err = v.conn.lastError;
    if (err) out.error = { kind: err.kind, message: err.message };
    if (this.missing(v)) {
      out.state = 'failed';
      out.error = { kind: 'vault-missing', message: `The folder ${v.spec.path} does not exist on ${v.spec.host}.` };
      if (this.offlineOk.has(id)) out.offlineCopyChosen = true;
    }
    if (v.watch) out.watch = { ...v.watch };
    if (v.server) out.server = { ...v.server };
    if (v.roundTripMs !== undefined) out.roundTripMs = v.roundTripMs;
    return out;
  }

  onStatus(cb: (id: string, status: RemoteVaultStatus) => void): () => void {
    this.statusSubs.add(cb);
    return () => this.statusSubs.delete(cb);
  }

  private emitStatus(id: string): void {
    if (!this.statusSubs.size) return;
    const s = this.status(id);
    for (const cb of [...this.statusSubs]) cb(id, s);
  }

  /** After the first connection and every reconnect: server details, queued config writes, then the catch-up events. */
  private async afterConnect(v: Vault): Promise<void> {
    if (v.closed || v.conn.state !== 'connected') return;
    if (this.up(v)) this.offlineOk.delete(v.spec.id);
    try {
      const t = this.now();
      const info = await v.conn.serverInfo();
      v.roundTripMs = this.now() - t;
      v.server = { node: info.node, git: info.git, version: info.appVersion };
      v.watch = info.watch;
    } catch (e) {
      this.log(`server.info failed: ${(e as Error).message}`);
    }
    if (!this.up(v)) return this.emitStatus(v.spec.id);
    this.flushPending(v);
    if (v.given) await this.resync(v).catch((e) => this.log(`resync failed: ${(e as Error).message}`));
    this.emitStatus(v.spec.id);
  }

  // ---- events ----------------------------------------------------------------------------------

  private onEvents(v: Vault, raw: FsEvent[]): void {
    const events: FsEvent[] = [];
    for (const e of raw) {
      if (!e || typeof e !== 'object' || !isSafeVaultPath(e.path)) continue;
      if (e.type === 'delete') {
        v.forgetTree(e.path);
        events.push({ type: 'delete', path: e.path });
      } else if ((e.type === 'create' || e.type === 'modify') && isFileStat(e.stat)) {
        if (isWatchedPath(e.path)) v.known.set(e.path, { ...e.stat });
        events.push({ type: e.type, path: e.path, stat: { ...e.stat } });
      } else this.log(`dropped a malformed file event for ${String(e.path)}`);
    }
    if (events.length < raw.length) this.log(`dropped ${raw.length - events.length} file events with unsafe paths`);
    this.fanOut(v, events);
  }

  private fanOut(v: Vault, events: FsEvent[]): void {
    if (!events.length) return;
    for (const win of v.watchers) this.o.send(win, 'tessera:fs-events', v.spec.id, events);
  }

  /** Lists the vault again and sends the differences from what the renderers last got as ordinary events. */
  private async resync(v: Vault): Promise<void> {
    const fresh = (await v.conn.listAll()).filter(isDirEntry);
    const before = new Map<string, FileStat>();
    for (const e of v.listing()) before.set(e.path, e.stat);
    const now = new Map(fresh.map((e) => [e.path, e.stat] as const));
    const events: FsEvent[] = [];
    for (const [p, stat] of now) {
      const old = before.get(p);
      if (!old) events.push({ type: 'create', path: p, stat });
      else if (old.type !== stat.type) events.push({ type: 'delete', path: p }, { type: 'create', path: p, stat });
      else if (old.mtime !== stat.mtime || old.size !== stat.size || v.missedOffline.has(p)) events.push({ type: 'modify', path: p, stat });
    }
    for (const p of before.keys()) if (!now.has(p)) events.push({ type: 'delete', path: p });
    v.missedOffline.clear();
    this.setListing(v, fresh);
    for (const e of events) if (e.type === 'delete') v.forgetTree(e.path);
    this.fanOut(v, events);
  }

  private setListing(v: Vault, entries: DirEntry[]): void {
    for (const p of [...v.known.keys()]) if (!isHiddenPath(p)) v.known.delete(p);
    for (const e of entries) v.known.set(e.path, { ...e.stat });
    v.fresh = this.up(v);
    v.given = true;
    v.cache.setListing(entries);
  }

  // ---- windows ---------------------------------------------------------------------------------

  watchStart(win: number, id: string): void {
    this.use(win, id).watchers.add(win);
  }

  watchStop(win: number, id: string): void {
    this.vaults.get(id)?.watchers.delete(win);
  }

  /** Git change notices for one window; the returned function stops them. */
  watchGit(win: number, id: string): () => void {
    const v = this.use(win, id);
    const existing = v.gitWatchers.get(win);
    if (existing) return existing;
    const stop = () => {
      if (v.gitWatchers.get(win) !== stop) return;
      v.gitWatchers.delete(win);
      if (!v.gitWatchers.size) {
        v.gitOff?.();
        v.gitOff = null;
      }
    };
    v.gitWatchers.set(win, stop);
    v.gitOff ??= v.conn.onGitChange(() => {
      for (const w of v.gitWatchers.keys()) this.o.send(w, 'tessera:git-change', id);
    });
    return stop;
  }

  // ---- reads -----------------------------------------------------------------------------------

  async listAll(win: number, id: string): Promise<DirEntry[]> {
    const v = this.use(win, id);
    if (await this.ready(v)) {
      try {
        const entries = (await v.conn.listAll()).filter(isDirEntry);
        this.setListing(v, entries);
        v.listed.add(win);
        return entries;
      } catch (e) {
        if (!isOffline(e)) throw plain(e);
      }
    }
    // A window that holds no copy yet is opening the vault. With the folder missing it gets the offline copy only when the user chose it.
    if (!v.listed.has(win) && this.missing(v) && !this.offlineOk.has(id)) {
      const message = `The folder ${v.spec.path} does not exist on ${v.spec.host}.`;
      throw new Error(JSON.stringify({ kind: 'vault-missing', message, stderr: '', offlineCopy: v.given || !!v.cache.persistedListing() }));
    }
    if (!v.given) {
      const persisted = v.cache.persistedListing();
      if (!persisted) throw offlineError(`${v.spec.host} is offline and this vault has no offline copy yet`);
      for (const e of persisted) if (!v.known.has(e.path)) v.known.set(e.path, e.stat);
      v.given = true;
    }
    v.listed.add(win);
    return v.listing();
  }

  async list(win: number, id: string, folder: unknown): Promise<DirEntry[]> {
    const v = this.use(win, id);
    const p = normalizeVaultPath(folder, 'folder');
    if (!(await this.ready(v))) throw offlineError(`${v.spec.host} is offline`);
    try {
      return (await v.conn.list(p)).filter(isDirEntry);
    } catch (e) {
      throw plain(e);
    }
  }

  async stat(win: number, id: string, rel: unknown): Promise<FileStat | null> {
    const v = this.use(win, id);
    const p = normalizeVaultPath(rel);
    const pend = v.pending.get(p);
    if (pend) return synthetic(pend.content, pend.at);
    if (await this.ready(v)) {
      try {
        const st = await v.conn.stat(p);
        if (st && !isFileStat(st)) throw new Error('EPROTO: malformed stat from the server');
        if (isWatchedPath(p) && p) {
          if (st) v.known.set(p, { ...st });
          else v.known.delete(p);
        }
        return st;
      } catch (e) {
        if (!isOffline(e)) throw plain(e);
      }
    }
    const known = v.known.get(p) ?? (v.given ? undefined : v.cache.persistedListing()?.find((e) => e.path === p)?.stat);
    if (known) return { ...known };
    // The listing covers every visible path, so absence there means absence; hidden paths are unknown.
    if (isHiddenPath(p) && p !== '') throw offlineError(`${p} is not available offline`);
    return null;
  }

  private async fromCache(v: Vault, win: number, p: string, checkStat: boolean): Promise<string | null> {
    if (checkStat) {
      const st = v.known.get(p);
      const e = v.cache.entry(p);
      if (!v.fresh || !isWatchedPath(p) || !st || !e || st.mtime !== e.mtime || st.size !== e.size) return null;
    }
    const hit = await v.cache.get(p);
    if (!hit) return null;
    v.record(win, p, hit.entry);
    return hit.text;
  }

  private delivered(v: Vault, win: number, p: string, text: string, stat: FileStat): void {
    if (isWatchedPath(p)) v.known.set(p, { ...stat });
    const entry = v.cache.put(p, text, stat);
    v.record(win, p, entry);
  }

  async readText(win: number, id: string, rel: unknown): Promise<string> {
    const v = this.use(win, id);
    const p = normalizeVaultPath(rel);
    const pend = v.pending.get(p);
    if (pend) return pend.content;
    if (await this.ready(v)) {
      const cached = await this.fromCache(v, win, p, true);
      if (cached !== null) return cached;
      try {
        const r = await v.conn.readText(p);
        if (!isFileStat(r.stat)) throw new Error('EPROTO: malformed stat from the server');
        this.delivered(v, win, p, r.text, r.stat);
        return r.text;
      } catch (e) {
        if (errorCode(e) === ErrorCode.ENOENT) {
          // The window now knows the file is gone, so its next write may create it.
          v.cache.drop(p);
          v.records.get(win)?.delete(p);
        }
        if (!isOffline(e)) throw plain(e);
      }
    }
    const cached = await this.fromCache(v, win, p, false);
    if (cached !== null) return cached;
    throw offlineError(`${p} is not available offline`);
  }

  /**
   * Cached paths come from the cache, the rest from the server in batches. While offline an
   * uncached path yields null, which the indexers skip, so the vault still opens; it is announced
   * as modified after the connection returns.
   */
  async readTextMany(win: number, id: string, rels: unknown): Promise<(string | null)[]> {
    if (!Array.isArray(rels)) throw new TypeError('paths must be an array');
    const v = this.use(win, id);
    const paths = rels.map((r) => normalizeVaultPath(r));
    const out: (string | null)[] = new Array(paths.length).fill(null);
    const todo: number[] = [];
    paths.forEach((p, i) => {
      const pend = v.pending.get(p);
      if (pend) out[i] = pend.content;
      else todo.push(i);
    });
    let offline = !(await this.ready(v));
    const missing: number[] = [];
    if (!offline) {
      for (const i of todo) {
        const cached = await this.fromCache(v, win, paths[i], true);
        if (cached !== null) out[i] = cached;
        else missing.push(i);
      }
      const batches: number[][] = [];
      for (let i = 0; i < missing.length; i += READ_BATCH) batches.push(missing.slice(i, i + READ_BATCH));
      const failed: number[] = [];
      let next = 0;
      const worker = async () => {
        while (next < batches.length) {
          const batch = batches[next++];
          let res: unknown;
          try {
            res = await v.conn.readTextMany(batch.map((i) => paths[i]));
          } catch (e) {
            if (!isOffline(e)) throw plain(e);
            failed.push(...batch);
            continue;
          }
          const arr = Array.isArray(res) ? res : [];
          batch.forEach((i, k) => {
            const r = arr[k] as { text?: unknown; stat?: unknown } | null | undefined;
            if (r && typeof r.text === 'string' && isFileStat(r.stat)) {
              this.delivered(v, win, paths[i], r.text, r.stat);
              out[i] = r.text;
            } else {
              v.cache.drop(paths[i]);
              v.records.get(win)?.delete(paths[i]);
            }
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(READ_PARALLEL, batches.length) }, worker));
      if (failed.length) {
        offline = true;
        todo.length = 0;
        todo.push(...failed);
      }
    }
    if (offline) {
      for (const i of todo) {
        const cached = await this.fromCache(v, win, paths[i], false);
        if (cached !== null) out[i] = cached;
        else v.missedOffline.add(paths[i]);
      }
    }
    return out;
  }

  async readBinary(win: number, id: string, rel: unknown): Promise<Uint8Array> {
    const v = this.use(win, id);
    const p = normalizeVaultPath(rel);
    if (!(await this.ready(v))) throw offlineError(`${v.spec.host} is offline`);
    try {
      return await v.conn.readBinary(p);
    } catch (e) {
      throw plain(e);
    }
  }

  // ---- writes ----------------------------------------------------------------------------------

  /**
   * With `opts.expect` the server checks the write against what the writer itself believes is there;
   * the window's record is moved forward by every read in the window (indexers included), so it can
   * vouch for text the writer never merged. Without it the record applies, for plugins and the like.
   */
  async writeText(win: number, id: string, rel: unknown, data: unknown, opts?: unknown): Promise<FileStat> {
    if (typeof data !== 'string') throw new TypeError('data must be a string');
    const expect = writeExpectation(opts);
    const v = this.use(win, id);
    const p = normalizeVaultPath(rel);
    if (!p) throw new Error('EISDIR: vault root');
    if (isConfigPath(p)) return this.writeConfig(v, p, data);
    if (!(await this.ready(v))) throw offlineError(`${v.spec.host} is offline; the change was not saved`);
    const ifMatch: WriteMatch | undefined = expect ?? v.records.get(win)?.get(p);
    try {
      const r = await v.conn.write(p, data, { ifMatch });
      this.delivered(v, win, p, data, r.stat);
      return r.stat;
    } catch (e) {
      if (errorCode(e) === ErrorCode.ECONFLICT) {
        v.cache.drop(p);
        v.record(win, p, CONFLICTED);
        throw new Error(`${ErrorCode.ECONFLICT}: ${p} changed on the server since this window read it`);
      }
      throw plain(e);
    }
  }

  /** Config writes go through one queue per vault, so a flush never lands after a newer direct write. */
  private writeConfig(v: Vault, p: string, data: string): Promise<FileStat> {
    const run = async (): Promise<FileStat> => {
      if (this.up(v)) {
        try {
          const r = await v.conn.write(p, data);
          await this.dropPending(v, p);
          v.cache.put(p, data, r.stat);
          return r.stat;
        } catch (e) {
          if (!isOffline(e)) throw plain(e);
        }
      }
      const at = this.now();
      await this.storePending(v, { path: p, content: data, at });
      return synthetic(data, at);
    };
    const job = v.configChain.then(run, run);
    v.configChain = job.catch(() => {});
    return job;
  }

  async writeBinary(win: number, id: string, rel: unknown, data: unknown): Promise<FileStat> {
    if (!(data instanceof Uint8Array)) throw new TypeError('data must be a Uint8Array');
    const v = this.use(win, id);
    const p = normalizeVaultPath(rel);
    if (!p) throw new Error('EISDIR: vault root');
    if (!(await this.ready(v))) throw offlineError(`${v.spec.host} is offline; the file was not saved`);
    try {
      const r = await v.conn.write(p, data);
      v.cache.drop(p);
      for (const recs of v.records.values()) recs.delete(p);
      if (isWatchedPath(p)) v.known.set(p, { ...r.stat });
      return r.stat;
    } catch (e) {
      throw plain(e);
    }
  }

  private async connected(win: number, id: string, what: string): Promise<Vault> {
    const v = this.use(win, id);
    if (!(await this.ready(v))) throw offlineError(`${v.spec.host} is offline; cannot ${what} until it reconnects`);
    return v;
  }

  async mkdir(win: number, id: string, rel: unknown): Promise<void> {
    const p = normalizeVaultPath(rel);
    const v = await this.connected(win, id, 'create folders');
    await v.conn.mkdir(p).catch((e) => Promise.reject(plain(e)));
  }

  async rename(win: number, id: string, from: unknown, to: unknown): Promise<void> {
    const a = normalizeVaultPath(from, 'from');
    const b = normalizeVaultPath(to, 'to');
    const v = await this.connected(win, id, 'rename');
    await v.conn.rename(a, b).catch((e) => Promise.reject(plain(e)));
    v.forgetTree(a);
    v.forgetTree(b);
  }

  async remove(win: number, id: string, rel: unknown): Promise<void> {
    const p = normalizeVaultPath(rel);
    const v = await this.connected(win, id, 'delete');
    await v.conn.remove(p).catch((e) => Promise.reject(plain(e)));
    v.forgetTree(p);
  }

  async rescan(win: number, id: string): Promise<void> {
    const v = this.use(win, id);
    // A missing folder is looked for again by a scan, so only a lost connection stops this.
    if (v.conn.state !== 'connected' && !(await this.ready(v))) throw offlineError(`${v.spec.host} is offline; cannot rescan until it reconnects`);
    await v.conn.rescan().catch((e) => Promise.reject(plain(e)));
  }

  // ---- git -------------------------------------------------------------------------------------

  /**
   * One `NativeGit` method. Failures reject like the local Git path: an `Error` whose message is
   * the JSON of a `GitErrorInfo`, including a plain sentence while offline.
   */
  async git(win: number, id: string, method: unknown, args: unknown[]): Promise<unknown> {
    if (!isGitMethod(method)) throw new GitError('INVALID', 'Unknown Git command.');
    if (method === 'worktreeAdd') {
      const o = args[0] as { path?: unknown } | undefined;
      if (!o || typeof o.path !== 'string' || !o.path) throw new GitError('INVALID', 'A worktree of a remote vault needs an absolute folder on the server; the local folder picker cannot choose one.');
    }
    const v = this.use(win, id);
    if (!(await this.ready(v))) throw new GitError('FAILED', `${v.spec.host} is offline. Git commands for this vault run once it reconnects.`);
    try {
      return await v.conn.git(method, args);
    } catch (e) {
      if (e instanceof GitError) throw e;
      if (isOffline(e)) throw new GitError('FAILED', `The connection to ${v.spec.host} was lost. Try again once it reconnects.`, (e as Error).message);
      const msg = e instanceof Error ? e.message : String(e);
      throw new GitError('FAILED', msg.split('\n')[0], msg);
    }
  }

  // ---- config write-behind ---------------------------------------------------------------------

  private pendingDir(v: Vault): string {
    return path.join(v.dir, 'pending-config');
  }

  private pendingFile(v: Vault, p: string): string {
    return path.join(this.pendingDir(v), `${sha256(p)}.json`);
  }

  private loadPending(v: Vault): void {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.pendingDir(v));
    } catch {
      return;
    }
    for (const name of names) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(this.pendingDir(v), name), 'utf8')) as Partial<Pending>;
        if (!isSafeVaultPath(raw.path) || !isConfigPath(raw.path) || typeof raw.content !== 'string' || typeof raw.at !== 'number' || `${sha256(raw.path)}.json` !== name) continue;
        v.pending.set(raw.path, { path: raw.path, content: raw.content, at: raw.at });
      } catch {
        // A damaged file is skipped; the next write to its path replaces it.
      }
    }
  }

  private pendingOnDisk(id: string): number {
    try {
      return fs.readdirSync(path.join(this.vaultDir(id), 'pending-config')).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).length;
    } catch {
      return 0;
    }
  }

  private async storePending(v: Vault, entry: Pending): Promise<void> {
    v.pending.set(entry.path, entry);
    this.emitStatus(v.spec.id);
    if (v.closed) return;
    await writeFileAtomic(this.pendingFile(v, entry.path), JSON.stringify(entry)).catch((e) => this.log(`could not store a pending config write: ${(e as Error).message}`));
  }

  private async dropPending(v: Vault, p: string): Promise<void> {
    if (!v.pending.delete(p)) return;
    this.emitStatus(v.spec.id);
    await fs.promises.unlink(this.pendingFile(v, p)).catch(() => {});
  }

  /** Sends each queued config write, newest content only and without `ifMatch`. */
  private flushPending(v: Vault): void {
    if (!v.pending.size) return;
    const run = async () => {
      for (const entry of [...v.pending.values()]) {
        if (v.closed || !this.up(v)) return;
        if (v.pending.get(entry.path) !== entry) continue;
        try {
          const r = await v.conn.write(entry.path, entry.content);
          v.cache.put(entry.path, entry.content, r.stat);
        } catch (e) {
          if (isOffline(e)) return;
          this.log(`dropped the queued write of ${entry.path}: ${(e as Error).message}`);
        }
        if (v.pending.get(entry.path) === entry) await this.dropPending(v, entry.path);
      }
    };
    v.configChain = v.configChain.then(run, run).catch(() => {});
  }

  // ---- browse and add --------------------------------------------------------------------------

  private closeBrowse(key: string, b: Browse): void {
    if (this.browsers.get(key) === b) this.browsers.delete(key);
    if (b.timer) clearTimeout(b.timer);
    b.conn.close();
  }

  /**
   * Folder names for the add dialog. One browse connection per host and node path is kept for a
   * minute after its last use. Start failures reject with the `RemoteStartError`.
   */
  async browse(host: string, folder: string, nodePath?: string): Promise<RemoteDirListing> {
    if (typeof folder !== 'string' || (folder !== '' && !folder.startsWith('/'))) throw new Error('EINVAL: the folder must be an absolute path');
    const key = `${host}\0${nodePath ?? ''}`;
    let b = this.browsers.get(key);
    if (b && b.conn.state !== 'connected' && b.conn.state !== 'connecting') {
      this.closeBrowse(key, b);
      b = undefined;
    }
    if (!b) {
      const conn = this.newConnection(host, null, nodePath);
      b = { conn, opening: conn.open(), timer: null };
      this.browsers.set(key, b);
    }
    const cur = b;
    if (cur.timer) clearTimeout(cur.timer);
    cur.timer = null;
    const idle = () => {
      if (cur.timer) clearTimeout(cur.timer);
      cur.timer = setTimeout(() => this.closeBrowse(key, cur), this.o.browseIdleMs ?? 60_000);
      cur.timer.unref?.();
    };
    try {
      await cur.opening;
    } catch (e) {
      this.closeBrowse(key, cur);
      throw e;
    }
    try {
      const r = await cur.conn.listDirs(folder);
      return { path: String(r.path), parent: typeof r.parent === 'string' ? r.parent : null, dirs: Array.isArray(r.dirs) ? r.dirs.filter((d): d is string => typeof d === 'string') : [] };
    } catch (e) {
      throw plain(e);
    } finally {
      idle();
    }
  }

  /** Opens a vault-mode connection once to prove the folder opens, then closes it. */
  async verify(host: string, folder: string, nodePath?: string): Promise<void> {
    const conn = this.newConnection(host, folder, nodePath);
    try {
      await conn.open();
    } finally {
      conn.close();
    }
  }
}
