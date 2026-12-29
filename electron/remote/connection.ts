/**
 * One remote vault (or a browse session) on one host: spawns `ssh`, runs the bootstrap, speaks the
 * protocol, reconnects with backoff and restarts watch subscriptions. Node-only; no `electron`.
 */
import { withoutAppImage } from '../appImageEnv';
import { spawn as nodeSpawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { DirEntry, FileStat, FsEvent } from '../../src/core/fs/VaultFS';
import type { GitErrorInfo } from '../../src/platform/gitNative';
import { GitError } from '../git/errors';
import { BootstrapError, buildRemoteCommand, buildSshArgs, loadBundle, readPreamble, validateHost, validateNodePath, type Bundle } from './bootstrap';
import {
  compatible,
  DEAD_AFTER_MS,
  DEFAULT_RESPONSE_LIMIT,
  ErrorCode,
  FEATURES,
  GIT_NETWORK_METHODS,
  GIT_NETWORK_TIMEOUT_MS,
  isIncompressible,
  LIST_RESPONSE_LIMIT,
  Method,
  MIN_PROTOCOL,
  PING_INTERVAL_MS,
  PROTOCOL,
  READ_BINARY_LIMIT,
  READ_TEXT_LIMIT,
  RECONNECT_BACKOFF_MS,
  RemoteError,
  STABLE_AFTER_MS,
  TRANSFER_TIMEOUT_MS,
  type ClientHello,
  type GitMethod,
  type ListDirsResult,
  type ReadStreamHeader,
  type ServerHello,
  type ServerInfo,
  type SessionOptions,
  type WriteMatch,
  type TextRead,
  type WatchStatusInfo,
  type WriteResult,
} from './protocol';
import { Peer, type RequestOptions, type Response } from './rpc';

/** What the connection needs from a spawned `ssh` (a `ChildProcess` fits). */
export interface SpawnedProcess {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type SpawnFn = (command: string, args: string[]) => SpawnedProcess;

export type ConnectionState = 'connecting' | 'connected' | 'offline' | 'failed';

export type StartErrorKind = 'auth' | 'host-key' | 'dns' | 'timeout' | 'refused' | 'ssh-missing' | 'node-missing' | 'node-too-old' | 'install' | 'protocol' | 'vault' | 'unknown';

/** A failed start: `kind` for the dialog, a plain `message`, and ssh's stderr verbatim. */
export class RemoteStartError extends Error {
  constructor(
    readonly kind: StartErrorKind,
    message: string,
    readonly stderr: string,
    readonly exitCode: number | null = null,
    /** For kind `vault`: the server's error code, `ENOENT` when the folder is not there. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'RemoteStartError';
  }
}

export interface RemoteConnectionOptions {
  /** SSH host, `user@host` or config alias. */
  host: string;
  /** Absolute vault folder on the server, or null for browse mode. */
  root: string | null;
  /** The built `tessera-server.mjs`; see `defaultBundlePath`. */
  bundlePath: string;
  appVersion: string;
  /** Explicit node on the server, tried before the mise shim and PATH. */
  nodePath?: string;
  sshPath?: string;
  spawn?: SpawnFn;
  pingIntervalMs?: number;
  deadAfterMs?: number;
  backoffMs?: number[];
  /** Whole start-up, from spawn to hello reply. */
  connectTimeoutMs?: number;
  /** A connection must stay up this long before the next loss starts the backoff from the first step again. */
  stableAfterMs?: number;
  /** Timeout of a call that sets none and does not stream; default 120 s. */
  requestTimeoutMs?: number;
  /** A received stream that is not read for this long is canceled; default 60 s. */
  streamIdleMs?: number;
  session?: SessionOptions;
  log?(message: string): void;
}

export interface CallOptions {
  payload?: Uint8Array;
  signal?: AbortSignal;
  timeoutMs?: number;
  stream?: boolean;
  maxBytes?: number;
  compress?: boolean;
}

export interface ReadStreamResult extends ReadStreamHeader {
  /** Chunks with backpressure; `break` or the signal stops the server. */
  chunks: AsyncIterable<Uint8Array>;
  cancel(): void;
}

const STDERR_LINES = 50;
const STDERR_LINE_BYTES = 4096;
const STDERR_TOTAL_BYTES = 32 * 1024;
const CONNECT_TIMEOUT_MS = 60_000;
const GIT_RESPONSE_LIMIT = 64 * 1024 * 1024;

const defaultSpawn: SpawnFn = (command, args) => nodeSpawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: withoutAppImage(process.env) });

/** Maps ssh's exit and stderr, or the bootstrap's error line, to a start error. */
export function classifyStartFailure(e: unknown, stderr: string, exitCode: number | null): RemoteStartError {
  if (e instanceof RemoteStartError) return e;
  const mk = (kind: StartErrorKind, msg: string) => new RemoteStartError(kind, msg, stderr, exitCode);
  if ((e as NodeJS.ErrnoException)?.code === 'ENOENT' && (e as NodeJS.ErrnoException).syscall?.startsWith('spawn')) return mk('ssh-missing', 'The ssh program was not found on this computer.');
  if (e instanceof BootstrapError) {
    if (e.kind === 'node-missing') return mk('node-missing', 'Node 20 or newer is required on the server, and no node was found there.');
    if (e.kind === 'node-too-old') return mk('node-too-old', `Node 20 or newer is required on the server; it has ${e.detail || 'an older version'}.`);
    if (e.kind === 'preamble-too-long') return mk('protocol', `The server printed too much before starting Tessera; a login script on it probably writes to the terminal (${e.detail}). Make that output conditional on an interactive shell.`);
    if (e.kind !== 'exited') return mk('install', `Installing the Tessera server failed (${e.kind}${e.detail ? `: ${e.detail}` : ''}).`);
  }
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No \S+ host key is known/i.test(stderr)) return mk('host-key', 'The server host key is unknown or has changed. Connect once from a terminal to accept the host key.');
  if (/Permission denied/i.test(stderr)) return mk('auth', 'The server refused the SSH login. Tessera logs in with keys only and never prompts: add your key to the SSH agent, or log in once from a terminal with ControlMaster set.');
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(stderr)) return mk('dns', 'The host name could not be resolved.');
  if (/timed out/i.test(stderr)) return mk('timeout', 'The connection to the server timed out.');
  if (/Connection refused/i.test(stderr)) return mk('refused', 'The server refused the connection.');
  if (e instanceof RemoteError && e.code === ErrorCode.ETIMEDOUT) return mk('timeout', `Starting the server timed out: ${e.message}`);
  return mk('unknown', `Could not start the Tessera server${exitCode !== null ? ` (ssh exited with ${exitCode})` : ''}: ${(e as Error)?.message ?? String(e)}`);
}

/**
 * One connection to a remote vault host. A failed first `open()` leaves the state `failed` and does
 * not retry by itself; the caller decides whether to call `open()` again. `onReconnected` fires only
 * after a reconnect that follows a connection that had been up, never for the first `open()`.
 */
export class RemoteConnection {
  state: ConnectionState = 'offline';
  /** The reason for the last failed start or reconnect attempt. */
  lastError: RemoteStartError | null = null;
  serverHello: ServerHello | null = null;
  private peer: Peer | null = null;
  /** Every `ssh` spawned and not yet gone, with its peer once there is one, so `close` can end them all. */
  private live = new Set<{ child: SpawnedProcess; peer: Peer | null }>();
  private bundle: Promise<Bundle> | null = null;
  private stderr: string[] = [];
  private stderrBytes = 0;
  private stableTimer: NodeJS.Timeout | null = null;
  private opening: Promise<void> | null = null;
  private closed = false;
  private attempts = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private attempting: Promise<void> | null = null;
  private stateSubs = new Set<(s: ConnectionState) => void>();
  private reconnectSubs = new Set<() => void>();
  private fsSubs = new Set<(events: FsEvent[]) => void>();
  private gitSubs = new Set<() => void>();
  private watchSubs = new Set<(s: WatchStatusInfo) => void>();
  private readonly spawnFn: SpawnFn;

  constructor(private o: RemoteConnectionOptions) {
    validateHost(o.host);
    if (o.nodePath !== undefined) validateNodePath(o.nodePath);
    if (o.root !== null && (typeof o.root !== 'string' || !o.root.startsWith('/'))) throw new Error('EINVAL: the vault root must be an absolute path or null');
    this.spawnFn = o.spawn ?? defaultSpawn;
  }

  // ---- lifecycle -----------------------------------------------------------------------------

  /** First connection. Rejects with a `RemoteStartError` and leaves the state 'failed'. */
  open(): Promise<void> {
    if (this.closed) return Promise.reject(new RemoteError(ErrorCode.EDISCONNECTED, 'connection closed'));
    // One attempt at a time: a second call joins the one in progress.
    if (this.opening) return this.opening;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.setState('connecting');
    const run = async () => {
      try {
        await this.attempt();
        this.setState('connected');
        this.watchStability();
        await this.startWatches();
      } catch (e) {
        this.lastError = e as RemoteStartError;
        this.setState('failed');
        throw e;
      } finally {
        this.opening = null;
      }
    };
    return (this.opening = run());
  }

  /** For wake and network-change events: retries at once when down, pings at once when up. */
  reconnectNow(): void {
    if (this.closed) return;
    if (this.state === 'connected') return this.peer?.pingNow();
    if (this.attempting || this.opening) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempts = 0;
    this.retry();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
    const p = this.peer;
    this.peer = null;
    p?.close();
    for (const ent of [...this.live]) this.dispose(ent);
    this.setState('offline');
  }

  /** Milliseconds one ping to the server took; rejects with `EDISCONNECTED` unless connected. */
  ping(): Promise<number> {
    const p = this.peer;
    if (!p || this.state !== 'connected') return Promise.reject(new RemoteError(ErrorCode.EDISCONNECTED, `not connected to ${this.o.host}`));
    return p.ping();
  }

  /** The last lines ssh and the bootstrap wrote to stderr. */
  stderrLines(): string[] {
    return [...this.stderr];
  }

  onState(cb: (s: ConnectionState) => void): () => void {
    this.stateSubs.add(cb);
    return () => this.stateSubs.delete(cb);
  }

  /** After a reconnect: the caller should list the vault again and replay pending writes. */
  onReconnected(cb: () => void): () => void {
    this.reconnectSubs.add(cb);
    return () => this.reconnectSubs.delete(cb);
  }

  /** File events; the first subscriber starts the server's watcher, the last one stops it. */
  onFsEvents(cb: (events: FsEvent[]) => void): () => void {
    this.fsSubs.add(cb);
    if (this.fsSubs.size === 1) void this.quiet(Method.WatchStart);
    return () => {
      if (this.fsSubs.delete(cb) && this.fsSubs.size === 0) void this.quiet(Method.WatchStop);
    };
  }

  onGitChange(cb: () => void): () => void {
    this.gitSubs.add(cb);
    if (this.gitSubs.size === 1) void this.quiet(Method.GitWatch);
    return () => {
      if (this.gitSubs.delete(cb) && this.gitSubs.size === 0) void this.quiet(Method.GitUnwatch);
    };
  }

  onWatchStatus(cb: (s: WatchStatusInfo) => void): () => void {
    this.watchSubs.add(cb);
    return () => this.watchSubs.delete(cb);
  }

  // ---- calls ---------------------------------------------------------------------------------

  /** Rejects at once with `EDISCONNECTED` unless connected. */
  call(method: string, args?: unknown, options: CallOptions = {}): Promise<Response> {
    const p = this.peer;
    if (!p || this.state !== 'connected') return Promise.reject(new RemoteError(ErrorCode.EDISCONNECTED, `not connected to ${this.o.host}`));
    const opts: RequestOptions = { ...options, maxBytes: options.maxBytes ?? DEFAULT_RESPONSE_LIMIT };
    return p.request(method, args, opts).catch((e: unknown) => {
      if (!(e instanceof RemoteError) || e.code !== ErrorCode.ENOVAULT) throw e;
      // The vault folder is gone. Callers treat that like a lost connection, so they keep their copy and queue their writes.
      this.dispatch({ watch: { state: 'failed', missing: true, reason: e.message.replace(/^ENOVAULT: /, '') } });
      throw new RemoteError(ErrorCode.EDISCONNECTED, e.message.replace(/^ENOVAULT: /, ''));
    });
  }

  async serverInfo(): Promise<ServerInfo> {
    return (await this.call(Method.ServerInfo)).value as ServerInfo;
  }

  /** Browse mode only: folder names in an absolute folder, or the home folder for ''. */
  async listDirs(path = ''): Promise<ListDirsResult> {
    return (await this.call(Method.ListDirs, { path })).value as ListDirsResult;
  }

  async listAll(): Promise<DirEntry[]> {
    return (await this.call(Method.ListAll, {}, { maxBytes: LIST_RESPONSE_LIMIT })).value as DirEntry[];
  }

  async list(folder: string): Promise<DirEntry[]> {
    return (await this.call(Method.List, { path: folder }, { maxBytes: LIST_RESPONSE_LIMIT })).value as DirEntry[];
  }

  async stat(path: string): Promise<FileStat | null> {
    return (await this.call(Method.Stat, { path })).value as FileStat | null;
  }

  async readText(path: string): Promise<TextRead> {
    const r = await this.call(Method.ReadText, { path }, { maxBytes: READ_TEXT_LIMIT });
    return { text: r.payload.toString('utf8'), stat: (r.value as { stat: FileStat }).stat };
  }

  /** A missing or unreadable file yields null. Callers batch paths (about 250 per call). */
  async readTextMany(paths: string[]): Promise<(TextRead | null)[]> {
    return (await this.call(Method.ReadTextMany, { paths }, { maxBytes: READ_TEXT_LIMIT })).value as (TextRead | null)[];
  }

  /** The whole file, up to `READ_BINARY_LIMIT`; larger files go through `readStream`. */
  async readBinary(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    return (await this.call(Method.ReadStream, { path }, { maxBytes: READ_BINARY_LIMIT, signal, timeoutMs: TRANSFER_TIMEOUT_MS })).payload;
  }

  /** `end` is inclusive, as in an HTTP range. */
  async readStream(path: string, range: { start?: number; end?: number; signal?: AbortSignal } = {}): Promise<ReadStreamResult> {
    const r = await this.call(Method.ReadStream, { path, start: range.start, end: range.end }, { stream: true, signal: range.signal });
    const header = r.value as ReadStreamHeader;
    const s = r.stream;
    if (!s) {
      const payload = r.payload;
      return { ...header, chunks: (async function* () { if (payload.length) yield payload; })(), cancel: () => {} };
    }
    // The listener goes when the stream ends, fails or is canceled, so a long-lived signal collects none.
    const signal = range.signal;
    const onAbort = () => s.cancel();
    const off = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
    const chunks = (async function* () {
      try {
        yield* s;
      } finally {
        off();
      }
    })();
    return {
      ...header,
      chunks,
      cancel: () => {
        off();
        s.cancel();
      },
    };
  }

  /**
   * Atomic write. With `ifMatch` the server refuses (`ECONFLICT`) when the file changed since it was
   * read; writing bytes the file already holds succeeds without a write, so a retry is safe.
   */
  async write(path: string, data: string | Uint8Array, opts: { ifMatch?: WriteMatch | null; signal?: AbortSignal } = {}): Promise<WriteResult> {
    const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const r = await this.call(Method.Write, { path, ifMatch: opts.ifMatch ?? undefined }, { payload, signal: opts.signal, compress: !isIncompressible(path), timeoutMs: TRANSFER_TIMEOUT_MS });
    return r.value as WriteResult;
  }

  async mkdir(path: string): Promise<void> {
    await this.call(Method.Mkdir, { path });
  }

  async rename(from: string, to: string): Promise<void> {
    await this.call(Method.Rename, { from, to });
  }

  async remove(path: string): Promise<void> {
    await this.call(Method.Remove, { path });
  }

  /** A full reconcile scan; resolves after its events were delivered. */
  async rescan(): Promise<void> {
    await this.call(Method.Rescan, {}, { timeoutMs: 120_000 });
  }

  /**
   * One `NativeGit` method, without the vault id. Git failures reject like the local path does: an
   * `Error` whose message is the JSON of a `GitErrorInfo`. Transport failures stay `RemoteError`.
   */
  async git<T = unknown>(method: GitMethod, args: unknown[] = [], opts: { signal?: AbortSignal } = {}): Promise<T> {
    try {
      const timeoutMs = GIT_NETWORK_METHODS.includes(method) ? GIT_NETWORK_TIMEOUT_MS : undefined;
      return (await this.call(Method.GitCall, { method, args }, { signal: opts.signal, maxBytes: GIT_RESPONSE_LIMIT, timeoutMs })).value as T;
    } catch (e) {
      if (e instanceof RemoteError && e.code === ErrorCode.EGIT && e.data && typeof e.data === 'object') {
        const info = e.data as GitErrorInfo;
        throw new GitError(info.code, info.message, info.detail);
      }
      throw e;
    }
  }

  // ---- internals -----------------------------------------------------------------------------

  private setState(s: ConnectionState): void {
    if (this.state === s) return;
    this.state = s;
    for (const cb of [...this.stateSubs]) cb(s);
  }

  private log(msg: string): void {
    this.o.log?.(msg);
  }

  private async quiet(method: string): Promise<void> {
    if (this.state !== 'connected') return;
    try {
      const r = await this.call(method);
      if (method === Method.WatchStart && r.value) this.dispatch({ watch: r.value });
    } catch (e) {
      this.log(`${method} failed: ${(e as Error).message}`);
    }
  }

  private async startWatches(): Promise<void> {
    await Promise.all([this.fsSubs.size ? this.quiet(Method.WatchStart) : null, this.gitSubs.size ? this.quiet(Method.GitWatch) : null]);
  }

  /** Closes the entry's peer and ends its `ssh`. Safe to repeat. */
  private dispose(ent: { child: SpawnedProcess; peer: Peer | null }): void {
    this.live.delete(ent);
    ent.peer?.close();
    try {
      ent.child.stdin?.end();
      ent.child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
  }

  /** Keeps the last lines of stderr within a line count, a per-line size and a total size, dropping the excess. */
  private pushStderr(text: string): void {
    const pieces = text.split(/\r?\n/);
    pieces.forEach((piece, i) => {
      if (i > 0 || !this.stderr.length) this.stderr.push('');
      const at = this.stderr.length - 1;
      const room = STDERR_LINE_BYTES - Buffer.byteLength(this.stderr[at]);
      if (room > 0 && piece) {
        const kept = Buffer.byteLength(piece) <= room ? piece : Buffer.from(piece).subarray(0, room).toString('utf8');
        this.stderr[at] += kept;
        this.stderrBytes += Buffer.byteLength(kept);
      }
    });
    while (this.stderr.length > STDERR_LINES || (this.stderrBytes > STDERR_TOTAL_BYTES && this.stderr.length > 1)) {
      this.stderrBytes -= Buffer.byteLength(this.stderr.shift()!);
    }
  }

  /** After a connection has stayed up long enough, the next loss retries from the first backoff step. */
  private watchStability(): void {
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.attempts = 0;
    }, this.o.stableAfterMs ?? STABLE_AFTER_MS);
    this.stableTimer.unref?.();
  }

  private dispatch(v: unknown): void {
    const ev = v as Record<string, unknown> | null;
    if (!ev || typeof ev !== 'object') return this.log('ignored a malformed event');
    if (Array.isArray(ev.events)) {
      const events = ev.events as FsEvent[];
      for (const cb of [...this.fsSubs]) cb(events);
    } else if (ev.resync === true) {
      for (const cb of [...this.reconnectSubs]) cb();
    } else if (ev.git === 'changed') {
      for (const cb of [...this.gitSubs]) cb();
    } else if (ev.watch && typeof ev.watch === 'object') {
      const s = ev.watch as WatchStatusInfo;
      for (const cb of [...this.watchSubs]) cb(s);
    } else this.log(`ignored an unknown event: ${Object.keys(ev).join(',')}`);
  }

  /** One spawn, bootstrap and handshake. A protocol mismatch reinstalls once, then fails. */
  private async attempt(reinstall = false): Promise<void> {
    const bundle = await (this.bundle ??= loadBundle(this.o.bundlePath));
    this.stderr = [];
    this.stderrBytes = 0;
    const command = buildRemoteCommand({ bundleHash: bundle.hash, bundleSize: bundle.data.length, nodePath: this.o.nodePath, reinstall });
    let exitCode: number | null = null;
    let spawnError: Error | null = null;
    let exited!: () => void;
    let errored!: (e: Error) => void;
    let stderrDone!: () => void;
    const exitedP = new Promise<void>((r) => (exited = r));
    const spawnFailed = new Promise<never>((_, reject) => (errored = reject));
    spawnFailed.catch(() => {});
    const stderrEnded = new Promise<void>((r) => (stderrDone = r));
    const child = this.spawnFn(this.o.sshPath ?? 'ssh', buildSshArgs(this.o.host, command));
    const ent: { child: SpawnedProcess; peer: Peer | null } = { child, peer: null };
    this.live.add(ent);
    child.on('error', (e) => {
      spawnError = e;
      exited();
      stderrDone();
      errored(e);
    });
    child.on('exit', (code) => {
      exitCode = code;
      this.live.delete(ent);
      exited();
    });
    if (child.stderr) {
      child.stderr.on('data', (b: Buffer) => this.pushStderr(b.toString('utf8')));
      child.stderr.on('end', () => stderrDone());
      child.stderr.on('close', () => stderrDone());
    } else stderrDone();
    child.stdin?.on('error', () => {});
    const fail = async (e: unknown): Promise<never> => {
      // `exit` can come before the last stderr bytes, so both are awaited before classifying.
      await Promise.race([Promise.all([exitedP, stderrEnded]), new Promise((r) => setTimeout(r, 1000).unref())]);
      this.dispose(ent);
      throw classifyStartFailure(spawnError ?? e, this.stderr.join('\n').trim(), exitCode);
    };
    const timeoutMs = this.o.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RemoteError(ErrorCode.ETIMEDOUT, `no answer within ${timeoutMs} ms`)), timeoutMs);
      timer.unref?.();
    });
    try {
      if (!child.stdout || !child.stdin) throw new Error('spawned process has no pipes');
      // An exit shows up as the end of stdout in readPreamble, after any error line ssh printed.
      const rest = await Promise.race([readPreamble(child.stdout, child.stdin, bundle), timeout, spawnFailed]);
      if (this.closed) throw new RemoteError(ErrorCode.EDISCONNECTED, 'closed during start-up');
      const peer = new Peer({
        side: 'client',
        input: child.stdout,
        output: child.stdin,
        initialData: rest,
        pingIntervalMs: this.o.pingIntervalMs ?? PING_INTERVAL_MS,
        deadAfterMs: this.o.deadAfterMs ?? DEAD_AFTER_MS,
        onEvent: (v) => this.dispatch(v),
        streamIdleMs: this.o.streamIdleMs,
        requestTimeoutMs: this.o.requestTimeoutMs,
        onClose: (err) => this.lost(ent, peer, err),
      });
      ent.peer = peer;
      child.stdout.resume();
      const hello: ClientHello = {
        protocol: PROTOCOL,
        minProtocol: MIN_PROTOCOL,
        appVersion: this.o.appVersion,
        bundleHash: bundle.hash,
        features: [...FEATURES],
        root: this.o.root,
        options: this.o.session,
      };
      let reply: ServerHello;
      try {
        reply = (await Promise.race([peer.hello(hello), timeout])) as ServerHello;
      } catch (e) {
        peer.close();
        if (e instanceof RemoteError && e.code !== ErrorCode.EDISCONNECTED && e.code !== ErrorCode.ETIMEDOUT) {
          this.dispose(ent);
          throw new RemoteStartError('vault', e.message, this.stderr.join('\n').trim(), null, e.code);
        }
        throw e;
      }
      if (!reply || typeof reply.protocol !== 'number' || typeof reply.minProtocol !== 'number' || !compatible(hello, reply)) {
        this.dispose(ent);
        const theirs = `${reply?.protocol}`;
        if (!reinstall) {
          this.log(`server speaks protocol ${theirs}; reinstalling the bundle`);
          return await this.attempt(true);
        }
        throw new RemoteStartError('protocol', `The server speaks protocol ${theirs} but this app speaks ${PROTOCOL}, even after reinstalling the server. Update Tessera on this computer or remove the server state folder on the host.`, this.stderr.join('\n').trim());
      }
      if (this.closed) {
        this.dispose(ent);
        throw new RemoteError(ErrorCode.EDISCONNECTED, 'closed during start-up');
      }
      // A bad frame right behind the hello closes the peer before this point; `lost` ignored it then.
      if (peer.closed) throw new RemoteError(ErrorCode.EDISCONNECTED, 'the server closed the connection after its hello');
      this.serverHello = reply;
      this.peer = peer;
      this.lastError = null;
    } catch (e) {
      if (e instanceof RemoteStartError) throw e;
      return fail(e);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private lost(ent: { child: SpawnedProcess; peer: Peer | null }, peer: Peer, err: RemoteError): void {
    if (this.peer !== peer) {
      // A peer that closes before it became the connection's (a superseded attempt) still takes its `ssh` with it.
      if (this.peer === null && !this.closed) this.dispose(ent);
      return;
    }
    this.peer = null;
    this.log(`connection lost: ${err.message}`);
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
    this.dispose(ent);
    if (this.closed) return;
    this.setState('offline');
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer || this.attempting || this.opening) return;
    const backoff = this.o.backoffMs ?? RECONNECT_BACKOFF_MS;
    const delay = backoff[Math.min(this.attempts, backoff.length - 1)];
    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retry();
    }, delay);
    this.retryTimer.unref?.();
  }

  private retry(): void {
    if (this.closed || this.attempting || this.opening) return;
    this.attempting = this.attempt()
      .then(
        () => {
          this.attempting = null;
          if (this.closed) return;
          this.setState('connected');
          this.watchStability();
          // Watches are seeded first, so the caller's relist on `reconnected` misses no change.
          return this.startWatches().then(() => {
            if (!this.closed) for (const cb of [...this.reconnectSubs]) cb();
          });
        },
        (e: RemoteStartError) => {
          this.attempting = null;
          this.lastError = e;
          this.log(`reconnect failed: ${e.message}`);
          if (this.closed) return;
          if (e.kind === 'protocol' || e.kind === 'vault') return this.setState('failed');
          if (this.state !== 'offline') this.setState('offline');
          this.scheduleRetry();
        },
      );
  }
}
