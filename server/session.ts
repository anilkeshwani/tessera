import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ops from '../electron/fsOps';
import { GitError } from '../electron/git/errors';
import { findGit } from '../electron/git/runner';
import { CHANGE_DEBOUNCE_MS, GitService } from '../electron/git/service';
import {
  BROWSE_METHODS,
  CHUNK_SIZE,
  compatible,
  ErrorCode,
  FEATURES,
  isGitMethod,
  isRefusedGitMethod,
  isIncompressible,
  MIN_PROTOCOL,
  Method,
  PROTOCOL,
  RECONCILE_MS,
  RemoteError,
  type ClientHello,
  type ListDirsResult,
  type ReadStreamHeader,
  type ServerEvent,
  type ServerHello,
  type ServerInfo,
  type WriteMatch,
  type WriteResult,
} from '../electron/remote/protocol';
import type { IncomingRequest, Reply } from '../electron/remote/rpc';
import { defaultStrategy, VaultMonitor, type WatchStrategy } from './monitor';

/** The id the server's GitService knows its one vault by. */
const VAULT_ID = 'remote';
const MIN_RECONCILE_MS = 20;

export interface SessionDeps {
  appVersion: string;
  bundleHash: string;
  /** Sends an event; false or a throw means it was not sent. The session never lets either escape. */
  emit(event: ServerEvent): boolean | void;
  /** Sees every git child, so the process can stop them on exit. */
  onGitChild(child: ChildProcess): void;
  log(message: string): void;
}

const invalid = (message: string) => new RemoteError(ErrorCode.EINVAL, message);

function obj(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw invalid('arguments must be an object');
  return v as Record<string, unknown>;
}

/** A vault-relative path. Absolute paths are refused outright: `resolveInside` would read `/x` as `<root>/x`. */
function rel(v: unknown, name = 'path'): string {
  if (typeof v !== 'string') throw invalid(`${name} must be a string`);
  if (v.includes('\0')) throw invalid(`${name} contains a NUL byte`);
  if (v.startsWith('/') || v.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(v)) throw invalid(`${name} must be relative to the vault: ${v}`);
  return v;
}

function int(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw invalid(`${name} must be a non-negative integer`);
  return v;
}

function statMatch(v: unknown): WriteMatch | null {
  if (v === undefined || v === null) return null;
  const o = obj(v);
  if (o.absent !== undefined) {
    if (o.absent !== true || Object.keys(o).length !== 1) throw invalid('ifMatch.absent must be true and alone');
    return { absent: true };
  }
  if (o.hash !== undefined && (typeof o.hash !== 'string' || !/^[0-9a-f]{64}$/.test(o.hash))) throw invalid('ifMatch.hash must be SHA-256 hex');
  const mtime = int(o.mtime, 'ifMatch.mtime');
  const size = int(o.size, 'ifMatch.size');
  if (mtime === undefined && size === undefined && typeof o.hash === 'string') return { hash: o.hash };
  if (mtime === undefined || size === undefined) throw invalid('ifMatch needs mtime and size, or a hash');
  return { mtime, size, hash: o.hash as string | undefined };
}

/** One byte range of an open file. Closing is tied to the iterator, so an abandoned stream frees its handle. */
class FileRange implements AsyncIterableIterator<Uint8Array> {
  private pos: number;
  private closed = false;

  constructor(
    private fh: fs.promises.FileHandle,
    start: number,
    private last: number,
  ) {
    this.pos = start;
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  async next(): Promise<IteratorResult<Uint8Array>> {
    if (this.closed || this.pos > this.last) {
      await this.close();
      return { value: undefined, done: true };
    }
    const want = Math.min(CHUNK_SIZE, this.last - this.pos + 1);
    const buf = Buffer.allocUnsafe(want);
    let bytesRead: number;
    try {
      ({ bytesRead } = await this.fh.read(buf, 0, want, this.pos));
    } catch (e) {
      await this.close();
      throw e;
    }
    if (bytesRead === 0) {
      // The file shrank while it was read.
      await this.close();
      throw new RemoteError(ErrorCode.EIO, 'file changed size while it was read');
    }
    this.pos += bytesRead;
    return { value: buf.subarray(0, bytesRead), done: false };
  }

  async return(): Promise<IteratorResult<Uint8Array>> {
    await this.close();
    return { value: undefined, done: true };
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.fh.close().catch(() => {});
  }
}

export class Session {
  mode: 'vault' | 'browse' = 'browse';
  root: string | null = null;
  private monitor: VaultMonitor | null = null;
  private monitorStarting: Promise<unknown> | null = null;
  private gitStop: (() => void) | null = null;
  /** A client asked for Git events; the watch starts once a repository exists. */
  private gitWanted = false;
  private git: GitService | null = null;
  private calls = new AsyncLocalStorage<AbortSignal>();
  private reconcileMs = RECONCILE_MS;
  private useWatcher = true;
  private tempsCleaned = false;
  private strategy: WatchStrategy = defaultStrategy();
  private maxWatches: number | undefined;
  private rootCheckMs: number | undefined;
  private gitPollMs: number | undefined;
  private gitTimer: NodeJS.Timeout | null = null;

  constructor(private d: SessionDeps) {}

  async hello(raw: unknown): Promise<ServerHello> {
    const h = obj(raw) as unknown as ClientHello;
    const mine: ServerHello = {
      protocol: PROTOCOL,
      minProtocol: MIN_PROTOCOL,
      appVersion: this.d.appVersion,
      bundleHash: this.d.bundleHash,
      features: [...FEATURES],
      mode: 'browse',
      root: null,
      node: process.version,
    };
    if (typeof h.protocol !== 'number' || typeof h.minProtocol !== 'number') throw new RemoteError(ErrorCode.EPROTO, 'hello lacks protocol numbers');
    // An incompatible client still gets this hello, so it can see the version and reinstall.
    if (!compatible(h, mine)) return mine;
    const opts = obj(h.options);
    const reconcile = int(opts.reconcileMs, 'options.reconcileMs');
    if (reconcile !== undefined) this.reconcileMs = Math.max(MIN_RECONCILE_MS, reconcile);
    if (opts.watcher === false) this.useWatcher = false;
    if (opts.watchStrategy === 'recursive' || opts.watchStrategy === 'folders') this.strategy = opts.watchStrategy;
    this.maxWatches = int(opts.maxWatches, 'options.maxWatches');
    this.rootCheckMs = int(opts.rootCheckMs, 'options.rootCheckMs');
    this.gitPollMs = int(opts.gitPollMs, 'options.gitPollMs');
    if (h.root === null || h.root === undefined) return mine;
    if (typeof h.root !== 'string' || !path.isAbsolute(h.root) || h.root.includes('\0')) throw invalid('the vault root must be an absolute path');
    const st = await fs.promises.stat(h.root).catch((e: NodeJS.ErrnoException) => {
      throw new RemoteError(e.code === 'ENOENT' ? ErrorCode.ENOENT : errnoOf(e), `The vault folder does not exist on the server: ${h.root}`);
    });
    if (!st.isDirectory()) throw new RemoteError(ErrorCode.ENOTDIR, `The vault path is not a folder: ${h.root}`);
    this.root = await fs.promises.realpath(h.root);
    this.mode = 'vault';
    await ops.cleanStaleConfigTemps(this.root).catch((e) => this.d.log(`cleanStaleConfigTemps: ${(e as Error).message}`));
    // At most once per session; a reconnect starts a new session on a new server process.
    if (!this.tempsCleaned) {
      this.tempsCleaned = true;
      const root = this.root;
      void ops.cleanStaleUploadTemps(root).then(
        (n) => n && this.d.log(`removed ${n} stale upload temporaries`),
        (e) => this.d.log(`cleanStaleUploadTemps: ${(e as Error).message}`),
      );
    }
    ops.setDuplicateLogger((m) => this.d.log(m));
    this.d.log(`vault mode at ${this.root}`);
    return { ...mine, mode: 'vault', root: this.root };
  }

  /**
   * A request that fails while the vault folder is gone fails with `ENOVAULT`, whatever the operation
   * reported, so the client never reads the loss of the vault as the loss of one file.
   */
  async handle(req: IncomingRequest): Promise<Reply> {
    try {
      return await this.dispatch(req);
    } catch (e) {
      if (this.mode !== 'vault' || !this.root || req.method === Method.ServerInfo || (e as RemoteError)?.code === ErrorCode.ENOVAULT) throw e;
      if (!(await this.vaultAbsent())) throw e;
      throw this.vaultGone();
    }
  }

  /** True only on a definite answer that the vault folder is not there; a check that fails otherwise says nothing. */
  private async vaultAbsent(): Promise<boolean> {
    try {
      return !(await fs.promises.stat(this.vault())).isDirectory();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ENOTDIR';
    }
  }

  private vaultGone(): RemoteError {
    // The client turns this error into a missing status of its own; the monitor then sends the real one.
    void this.monitor?.announce();
    return new RemoteError(ErrorCode.ENOVAULT, `The vault folder does not exist on the server: ${this.root}`);
  }

  private async dispatch(req: IncomingRequest): Promise<Reply> {
    if (this.mode === 'browse' && !BROWSE_METHODS.includes(req.method)) throw new RemoteError(ErrorCode.EACCES, `${req.method} needs a vault; this session is in browse mode`);
    const a = req.method === Method.GitCall ? req.args : obj(req.args);
    const args = a as Record<string, unknown>;
    switch (req.method) {
      case Method.ServerInfo:
        return { value: await this.info() };
      case Method.ListDirs:
        if (this.mode === 'vault') throw new RemoteError(ErrorCode.EACCES, 'host.listDirs is only available before a vault is opened');
        return { value: await listDirs(args.path) };
      case Method.ListAll:
        return { value: await this.withVault(() => ops.listAll(this.vault())) };
      case Method.List:
        return { value: await this.withVault(() => ops.list(this.vault(), rel(args.path ?? ''))) };
      case Method.Stat:
        return { value: await this.withVault(() => ops.stat(this.vault(), rel(args.path))) };
      case Method.ReadText: {
        const r = await ops.readTextWithStat(this.vault(), rel(args.path));
        return { value: { stat: r.stat }, payload: Buffer.from(r.text, 'utf8') };
      }
      case Method.ReadTextMany: {
        if (!Array.isArray(args.paths)) throw invalid('paths must be an array');
        const paths = args.paths.map((p) => rel(p));
        return { value: await this.withVault(() => ops.readTextManyWithStat(this.vault(), paths)) };
      }
      case Method.ReadStream:
        return this.readStream(args);
      case Method.Write: {
        const out = await ops.writeChecked(this.vault(), rel(args.path), req.body ?? req.payload, { ifMatch: statMatch(args.ifMatch), fsync: true, skipIfSame: true, hash: true });
        return { value: { stat: out.stat, hash: out.hash! } satisfies WriteResult };
      }
      case Method.Mkdir:
        await ops.mkdir(this.vault(), rel(args.path));
        return {};
      case Method.Rename:
        await ops.rename(this.vault(), rel(args.from, 'from'), rel(args.to, 'to'));
        return {};
      case Method.Remove:
        await ops.remove(this.vault(), rel(args.path));
        return {};
      case Method.Rescan:
        await this.monitorStarting;
        await this.monitor?.rescan();
        return {};
      case Method.WatchStart:
        return { value: await this.watchStart() };
      case Method.WatchStop:
        this.monitor?.stop();
        this.monitor = null;
        this.monitorStarting = null;
        return { value: { state: 'off' } };
      case Method.GitCall:
        return { value: await this.gitCall(a, req.signal) };
      case Method.GitWatch:
        this.gitWanted = true;
        await this.startGitWatch();
        return {};
      case Method.GitUnwatch:
        this.gitWanted = false;
        this.gitStop?.();
        this.gitStop = null;
        return {};
      default:
        throw new RemoteError(ErrorCode.ENOSYS, `unknown method ${req.method}`);
    }
  }

  dispose(): void {
    this.monitor?.stop();
    this.monitor = null;
    this.gitStop?.();
    this.gitStop = null;
    if (this.gitTimer) clearTimeout(this.gitTimer);
    this.gitTimer = null;
    this.git?.dispose();
  }

  /** Sends an event without letting a failure (an oversized event, a closed pipe) escape into a timer or watcher callback. */
  private send(event: ServerEvent): boolean {
    try {
      return this.d.emit(event) !== false;
    } catch (e) {
      this.d.log(`event not sent: ${(e as Error).message}`);
      return false;
    }
  }

  /** File changes alter `git status` too, and the git dir does not move when an edit does not stage. */
  private scheduleGitChange(): void {
    if (!this.gitStop || this.gitTimer) return;
    this.gitTimer = setTimeout(() => {
      this.gitTimer = null;
      void this.git?.markChanged(VAULT_ID);
      this.send({ git: 'changed' });
    }, CHANGE_DEBOUNCE_MS);
    this.gitTimer.unref?.();
  }

  private vault(): string {
    if (!this.root) throw new RemoteError(ErrorCode.EACCES, 'no vault is open');
    return this.root;
  }

  /**
   * Runs an operation that answers "nothing there" for a missing vault folder (an empty listing, a null
   * stat, null texts) and checks the folder afterward, so the client never takes the loss of the vault
   * for an empty vault or for deleted notes.
   */
  private async withVault<T>(fn: () => Promise<T>): Promise<T> {
    const out = await fn();
    await this.presentVault();
    return out;
  }

  private async presentVault(): Promise<string> {
    if (await this.vaultAbsent()) throw this.vaultGone();
    return this.vault();
  }

  private async info(): Promise<ServerInfo> {
    const git = await findGit().catch(() => null);
    return {
      protocol: PROTOCOL,
      appVersion: this.d.appVersion,
      bundleHash: this.d.bundleHash,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      git: git?.version ?? null,
      mode: this.mode,
      root: this.root,
      watch: this.monitor?.status ?? { state: 'off' },
      pid: process.pid,
    };
  }

  private async watchStart() {
    if (!this.monitor) {
      const m = new VaultMonitor({
        root: this.vault(),
        emit: (events) => {
          const ok = this.send({ events });
          this.scheduleGitChange();
          return ok;
        },
        onStatus: (s) => void this.send({ watch: s }),
        resync: () => void this.send({ resync: true }),
        reconcileMs: this.reconcileMs,
        watcher: this.useWatcher,
        strategy: this.strategy,
        maxWatches: this.maxWatches,
        rootCheckMs: this.rootCheckMs,
        log: (msg) => this.d.log(msg),
      });
      this.monitor = m;
      this.monitorStarting = m.start();
    }
    await this.monitorStarting;
    return this.monitor?.status ?? { state: 'off' };
  }

  private async readStream(args: Record<string, unknown>): Promise<Reply> {
    const p = rel(args.path);
    const fh = await ops.openRegular(await ops.resolveReal(this.vault(), p), p);
    try {
      const st = await fh.stat();
      const size = st.size;
      const start = int(args.start, 'start') ?? 0;
      const end = Math.min(int(args.end, 'end') ?? size - 1, size - 1);
      const last = start >= size ? start - 1 : Math.max(end, start - 1);
      const stat = ops.toFileStat(st);
      const header: ReadStreamHeader = { size, mtime: stat.mtime, stat, start, end: last };
      return { value: header, stream: new FileRange(fh, start, last), compress: !isIncompressible(p) };
    } catch (e) {
      await fh.close().catch(() => {});
      throw e;
    }
  }

  /** A vault without a repository yet is not an error: the watch is retried after later Git calls. */
  private async startGitWatch(): Promise<void> {
    if (this.gitStop) return;
    try {
      const stop = await this.gitService().watch(VAULT_ID, () => void this.send({ git: 'changed' }));
      if (this.gitStop || !this.gitWanted) stop();
      else this.gitStop = stop;
    } catch (e) {
      if (!(e instanceof GitError && (e.code === 'NO_REPO' || e.code === 'NO_GIT'))) this.d.log(`git watch failed: ${(e as Error).message}`);
    }
  }

  private gitService(): GitService {
    return (this.git ??= new GitService({
      vaultPath: (id) => {
        if (id !== VAULT_ID) throw new GitError('INVALID', 'Unknown vault.');
        return this.vault();
      },
      watchMode: this.strategy === 'folders' ? 'poll' : 'recursive',
      pollMs: this.gitPollMs,
      env: process.env.GIT_CEILING_DIRECTORIES ? { GIT_CEILING_DIRECTORIES: process.env.GIT_CEILING_DIRECTORIES } : undefined,
      onSpawn: (child) => {
        this.d.onGitChild(child);
        // The request that started this child, found through the async context of its call.
        const signal = this.calls.getStore();
        if (!signal) return;
        const kill = () => child.kill('SIGTERM');
        if (signal.aborted) kill();
        else {
          signal.addEventListener('abort', kill, { once: true });
          child.once('exit', () => signal.removeEventListener('abort', kill));
        }
      },
    }));
  }

  private async gitCall(raw: unknown, signal: AbortSignal): Promise<unknown> {
    const o = obj(raw);
    if (isRefusedGitMethod(o.method)) throw new RemoteError(ErrorCode.ENOTSUP, `git ${String(o.method)} is not available on a remote vault`);
    if (!isGitMethod(o.method)) throw invalid(`git method not allowed: ${String(o.method)}`);
    const args = o.args ?? [];
    if (!Array.isArray(args) || args.length > 4) throw invalid('git args must be an array of at most 4 items');
    const svc = this.gitService();
    const fn = (svc[o.method] as (...xs: unknown[]) => Promise<unknown>).bind(svc);
    try {
      const result = await this.calls.run(signal, () => fn(VAULT_ID, ...args));
      // As electron/git.ts does on every status: a repository made by init or a terminal gets its watch now.
      if (this.gitWanted && !this.gitStop) void this.startGitWatch();
      return result;
    } catch (err) {
      if (signal.aborted) throw new RemoteError(ErrorCode.ECANCELED, `git ${o.method} canceled`);
      // Same conversion as electron/git.ts, so the client rebuilds the GitErrorInfo a local vault gives.
      const g = err instanceof GitError ? err : new GitError('FAILED', err instanceof Error ? err.message.split('\n')[0] : String(err), String(err));
      throw new RemoteError(ErrorCode.EGIT, g.summary, g.info);
    }
  }
}

function errnoOf(e: NodeJS.ErrnoException): string {
  return typeof e.code === 'string' ? e.code : ErrorCode.EIO;
}

/** Folder names in one absolute folder (the home folder for ''), for the add-vault dialog. */
async function listDirs(raw: unknown): Promise<ListDirsResult> {
  const p = raw === undefined || raw === null || raw === '' ? os.homedir() : raw;
  if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw invalid('path must be absolute or empty');
  const real = await fs.promises.realpath(p);
  const entries = await fs.promises.readdir(real, { withFileTypes: true });
  const dirs: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) dirs.push(e.name);
    else if (e.isSymbolicLink()) {
      const st = await fs.promises.stat(path.join(real, e.name)).catch(() => null);
      if (st?.isDirectory()) dirs.push(e.name);
    }
  }
  dirs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parent = path.dirname(real);
  return { path: real, parent: parent === real ? null : parent, dirs };
}
