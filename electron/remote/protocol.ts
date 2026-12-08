/**
 * Remote vault protocol: shared by the client (Electron main) and the server (`server/main.ts`).
 * Nothing here may import `electron`, because the server bundle runs under plain Node.
 */
import type { NativeGit } from '../../src/platform/gitNative';

/** Bumped when a change breaks older peers. Additions inside one version go through `features`. */
export const PROTOCOL = 1;
/** The oldest protocol this build still speaks. */
export const MIN_PROTOCOL = 1;
export const FEATURES = ['streams', 'deflate', 'watch-status', 'git'] as const;

export interface Hello {
  protocol: number;
  minProtocol: number;
  appVersion: string;
  /** SHA-256 of the server bundle the client installed. */
  bundleHash: string;
  features: string[];
}

export interface ClientHello extends Hello {
  /** Absolute vault folder on the server, or null for browse mode. */
  root: string | null;
  options?: SessionOptions;
}

export interface SessionOptions {
  /** Interval of the full reconcile scan; default `RECONCILE_MS`, at least 20 ms. */
  reconcileMs?: number;
  /** False runs without `fs.watch`, on reconcile scans alone (tests use it). */
  watcher?: boolean;
  /** Which file watcher the server runs; default `folders` on Linux and `recursive` elsewhere (tests pick one). */
  watchStrategy?: 'recursive' | 'folders';
  /** Cap on folder watches for the `folders` strategy; default 8192. */
  maxWatches?: number;
  /** Interval of the check that the vault folder itself still exists; default 2000 ms. */
  rootCheckMs?: number;
  /** Seconds-level poll of the Git dir files that Git changes; default 5000 ms. */
  gitPollMs?: number;
}

export interface ServerHello extends Hello {
  mode: 'vault' | 'browse';
  /** The vault folder after `realpath`, or null in browse mode. */
  root: string | null;
  node: string;
}

/** True when the two version ranges share a protocol number. */
export function compatible(a: Hello, b: Hello): boolean {
  return Math.max(a.minProtocol, b.minProtocol) <= Math.min(a.protocol, b.protocol);
}

// ---- framing ---------------------------------------------------------------------------------

export const FrameType = {
  Request: 1,
  Response: 2,
  Error: 3,
  Event: 4,
  Chunk: 5,
  Cancel: 6,
  Credit: 7,
  Ping: 8,
  Pong: 9,
} as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

/** Bytes after the length field: type, flags, id and header length. */
export const FRAME_FIXED = 10;
/** Largest value of the length field. A reader that sees more closes the connection. */
export const MAX_FRAME = 1024 * 1024 + 64 * 1024;
export const FLAG_DEFLATE = 1;
/** Payloads at or below this size are sent uncompressed. */
export const COMPRESS_MIN = 1024;

// ---- flow control ----------------------------------------------------------------------------

export const CHUNK_SIZE = 256 * 1024;
/** Credit each stream starts with, in uncompressed payload bytes. */
export const INITIAL_CREDIT = 1024 * 1024;
/** Uncredited stream bytes one side may have in flight across all its streams. */
export const INFLIGHT_CAP = 8 * 1024 * 1024;
/** Payloads above this size travel as a stream instead of one frame. */
export const INLINE_MAX = 1024 * 1024;
/** JSON values above this size travel in the payload, where they are compressed and can stream. */
export const JSON_INLINE_MAX = 32 * 1024;
/** Response limit for a call that names none: metadata answers are small. */
export const DEFAULT_RESPONSE_LIMIT = 4 * 1024 * 1024;
/** Response limits for the calls whose answers grow with the vault. */
export const LIST_RESPONSE_LIMIT = 64 * 1024 * 1024;
export const READ_TEXT_LIMIT = 64 * 1024 * 1024;
/** `readBinary` collects a whole file; larger files go through `readStream`. */
export const READ_BINARY_LIMIT = 256 * 1024 * 1024;
/** Bytes the client holds in responses being collected at one time, across all requests. */
export const COLLECT_BUDGET = 320 * 1024 * 1024;
/** Request bodies the server collects into memory (JSON args, small writes). */
export const REQUEST_BODY_LIMIT = 16 * 1024 * 1024;
/** Largest file write; uploads are streamed to the temporary file, not held in memory. */
export const UPLOAD_LIMIT = 256 * 1024 * 1024;

// ---- timing ----------------------------------------------------------------------------------

export const PING_INTERVAL_MS = 10_000;
/** The client declares the connection dead after this long without any frame from the server. */
export const DEAD_AFTER_MS = 30_000;
/** Full rescan of the vault that catches events the watcher dropped. */
export const RECONCILE_MS = 30_000;
export const IDLE_TIMEOUT_MS = 120_000;
/** A call that sets no timeout and does not stream fails with `ETIMEDOUT` after this long. */
export const REQUEST_TIMEOUT_MS = 120_000;
/** Network Git calls get more than the 120 s limit the Git runner puts on the command itself. */
export const GIT_NETWORK_TIMEOUT_MS = 150_000;
/** Whole-file uploads and downloads of up to 256 MiB need longer than a metadata call. */
export const TRANSFER_TIMEOUT_MS = 600_000;
/** A received stream that no consumer takes a chunk from for this long is canceled. */
export const STREAM_IDLE_MS = 60_000;
/** A connection must stay up this long before the reconnect backoff starts over. */
export const STABLE_AFTER_MS = 30_000;
export const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15_000];

// ---- methods ---------------------------------------------------------------------------------

export const Method = {
  ServerInfo: 'server.info',
  ListDirs: 'host.listDirs',
  ListAll: 'fs.listAll',
  List: 'fs.list',
  Stat: 'fs.stat',
  ReadText: 'fs.readText',
  ReadTextMany: 'fs.readTextMany',
  ReadStream: 'fs.readStream',
  Write: 'fs.write',
  Mkdir: 'fs.mkdir',
  Rename: 'fs.rename',
  Remove: 'fs.remove',
  Rescan: 'fs.rescan',
  WatchStart: 'watch.start',
  WatchStop: 'watch.stop',
  GitCall: 'git.call',
  GitWatch: 'git.watch',
  GitUnwatch: 'git.unwatch',
} as const;
export type MethodName = (typeof Method)[keyof typeof Method];

/** The only methods a browse-mode session (no vault root) accepts. */
export const BROWSE_METHODS: readonly string[] = [Method.ServerInfo, Method.ListDirs];

export type GitMethod = Exclude<keyof NativeGit, 'onChange'>;

/** Every `NativeGit` method except `onChange`; `git.call` refuses anything else. */
export const GIT_METHODS = [
  'repoInfo', 'init', 'status', 'diff', 'showFile',
  'stage', 'stageAll', 'unstage', 'unstageAll', 'discard', 'applyPatch',
  'commit', 'undoLastCommit',
  'log', 'logFiles', 'commitDetails', 'blame',
  'branches', 'createBranch', 'checkout', 'renameBranch', 'deleteBranch', 'merge', 'rebase', 'cherryPick', 'revert', 'continueOperation', 'abortOperation',
  'tags', 'createTag', 'deleteTag',
  'remotes', 'addRemote', 'removeRemote', 'setRemoteUrl',
  'fetch', 'pull', 'push',
  'stashes', 'stashPush', 'stashApply', 'stashPop', 'stashDrop',
  'worktrees',
] as const satisfies readonly GitMethod[];

/**
 * Worktree writes take a path and would create or delete a checkout anywhere the SSH user can write,
 * so the server refuses them with `ENOTSUP`.
 */
export const GIT_REFUSED_METHODS = ['worktreeAdd', 'worktreeRemove', 'worktreePrune', 'worktreeRepair'] as const satisfies readonly GitMethod[];

// A compile error here means a NativeGit method is in neither list.
const gitMethodsComplete: Exclude<GitMethod, (typeof GIT_METHODS)[number] | (typeof GIT_REFUSED_METHODS)[number]> extends never ? true : never = true;
void gitMethodsComplete;

export function isRefusedGitMethod(m: unknown): boolean {
  return typeof m === 'string' && (GIT_REFUSED_METHODS as readonly string[]).includes(m);
}

export const GIT_NETWORK_METHODS: readonly GitMethod[] = ['fetch', 'pull', 'push'];

export function isGitMethod(m: unknown): m is GitMethod {
  return typeof m === 'string' && (GIT_METHODS as readonly string[]).includes(m);
}

// ---- shared shapes ---------------------------------------------------------------------------

/** What a write expects to replace: the stat and SHA-256 (hex) of the bytes the editor loaded. */
export interface StatMatch {
  mtime: number;
  size: number;
  hash?: string;
}

/**
 * `fs.write`'s `ifMatch`: a `StatMatch`, `{ hash }` (the current bytes must hash to it, whatever their
 * stat) or `{ absent: true }` (no file may exist). Bytes equal to the new data always pass.
 */
export type WriteMatch = StatMatch | { hash: string } | { absent: true };

export interface WriteResult {
  stat: import('../../src/core/fs/VaultFS').FileStat;
  /** SHA-256 hex of the bytes now on disk. */
  hash: string;
}

/** A text read with the stat of the same open file handle. */
export interface TextRead {
  text: string;
  stat: import('../../src/core/fs/VaultFS').FileStat;
}

export type WatchState = 'ok' | 'degraded' | 'failed' | 'off';

export interface WatchStatusInfo {
  state: WatchState;
  reason?: string;
  /** The vault folder itself is not on the server: deleted, moved or on a disk that is not mounted. */
  missing?: boolean;
}

export interface ServerInfo {
  protocol: number;
  appVersion: string;
  bundleHash: string;
  node: string;
  platform: string;
  arch: string;
  git: string | null;
  mode: 'vault' | 'browse';
  root: string | null;
  watch: WatchStatusInfo;
  pid: number;
}

export interface ListDirsResult {
  /** The folder listed, after `realpath`. */
  path: string;
  /** Its parent, or null at `/`. */
  parent: string | null;
  /** Folder names only, sorted, without dot folders. */
  dirs: string[];
}

export interface ReadStreamHeader {
  /** Size of the whole file. */
  size: number;
  mtime: number;
  stat: import('../../src/core/fs/VaultFS').FileStat;
  /** First byte sent. */
  start: number;
  /** Last byte sent, inclusive; `start - 1` for an empty range. */
  end: number;
}

/** Server-sent event bodies. Exactly one key is set. */
export type ServerEvent =
  | { events: import('../../src/core/fs/VaultFS').FsEvent[] }
  | { git: 'changed' }
  | { watch: WatchStatusInfo }
  /** An event could not be sent; the client lists the vault again, as after a reconnect. */
  | { resync: true };

// ---- errors ----------------------------------------------------------------------------------

export const ErrorCode = {
  ENOENT: 'ENOENT',
  EEXIST: 'EEXIST',
  EACCES: 'EACCES',
  EINVAL: 'EINVAL',
  EISDIR: 'EISDIR',
  ENOTDIR: 'ENOTDIR',
  ECONFLICT: 'ECONFLICT',
  ECANCELED: 'ECANCELED',
  EDISCONNECTED: 'EDISCONNECTED',
  ETIMEDOUT: 'ETIMEDOUT',
  EPROTO: 'EPROTO',
  ENOSYS: 'ENOSYS',
  /** The method exists but this server refuses it. */
  ENOTSUP: 'ENOTSUP',
  /** A Git failure; `data` is the `GitErrorInfo`. */
  EGIT: 'EGIT',
  EIO: 'EIO',
  /** The vault folder itself is not on the server. The client reports it as a lost vault, never as a lost file. */
  ENOVAULT: 'ENOVAULT',
} as const;

/** An error that crossed the wire, or a transport failure. `message` starts with the code. */
export class RemoteError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(message.startsWith(code) ? message : `${code}: ${message}`);
    this.name = 'RemoteError';
  }
}

const ERRNO_PREFIX = /^(E[A-Z0-9]+)(?::|\b)/;

/** The wire code for any thrown value: `.code` when it is an errno name, else a leading `EXXX:` in the message. */
export function errorCode(e: unknown): string {
  if (e instanceof RemoteError) return e.code;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return code;
  const m = ERRNO_PREFIX.exec(String((e as Error)?.message ?? ''));
  return m ? m[1] : ErrorCode.EIO;
}

// ---- media -----------------------------------------------------------------------------------

const INCOMPRESSIBLE = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'ico',
  'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'webm',
  'mp4', 'm4v', 'mov', 'mkv', 'avi',
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar',
  'pdf', 'woff', 'woff2', 'docx', 'xlsx', 'pptx', 'epub',
]);

/** Media and archives skip deflate: it costs CPU and saves nothing on already-compressed bytes. */
export function isIncompressible(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot >= 0 && INCOMPRESSIBLE.has(path.slice(dot + 1).toLowerCase());
}
