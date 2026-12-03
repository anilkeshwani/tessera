/**
 * Types for the sync engine. The isomorphic-git surface the engine uses is declared here as
 * `GitApi`, so only `gitApi.ts` imports the package itself.
 */

/** Per-device sync settings, stored in `.git/tessera-sync/config.json` (never committed). */
export interface SyncConfig {
  /** https URL of the repository, without credentials. */
  remoteUrl: string;
  branch: string;
  authorName: string;
  authorEmail: string;
  /** Shown in commit messages, conflict file names and history. */
  deviceName: string;
  /** Commits to fetch on the first connect; 0 fetches the full history. */
  depth: number;
  /** Key under which this device stored the token (Electron main process, keychain or local storage). */
  credentialId: string;
  /** PWA only: base URL of a CORS proxy. Empty means sync is unavailable in the browser. */
  corsProxy: string;
}

export interface GitHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: AsyncIterableIterator<Uint8Array>;
}

export interface GitHttpResponse {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: AsyncIterableIterator<Uint8Array>;
  statusCode: number;
  statusMessage: string;
}

/** isomorphic-git's HttpClient shape. Transports add credentials themselves. */
export interface GitHttpClient {
  request(req: GitHttpRequest): Promise<GitHttpResponse>;
}

export interface TreeEntry {
  mode: string;
  path: string;
  oid: string;
  type: 'commit' | 'blob' | 'tree';
}

export interface CommitInfo {
  oid: string;
  commit: {
    message: string;
    tree: string;
    parent: string[];
    author: { name: string; email: string; timestamp: number; timezoneOffset: number };
    committer: { name: string; email: string; timestamp: number; timezoneOffset: number };
  };
}

/** isomorphic-git's promise `fs` client shape; implemented by `VaultGitFs`. */
export interface GitFsClient {
  promises: {
    readFile: Function;
    writeFile: Function;
    unlink: Function;
    readdir: Function;
    mkdir: Function;
    rmdir: Function;
    stat: Function;
    lstat: Function;
    readlink?: Function;
    symlink?: Function;
    chmod?: Function;
  };
}

type Base = { fs: GitFsClient; dir: string; cache?: object };
type Person = { name: string; email: string; timestamp?: number; timezoneOffset?: number };
type Progress = (p: { phase: string; loaded: number; total: number }) => void;

export interface GitApi {
  init(a: Base & { defaultBranch?: string }): Promise<void>;
  setConfig(a: Base & { path: string; value: string | boolean | undefined }): Promise<void>;
  getConfig(a: Base & { path: string }): Promise<unknown>;
  statusMatrix(a: Base & { filepaths?: string[]; filter?: (p: string) => boolean }): Promise<[string, 0 | 1, 0 | 1 | 2, 0 | 1 | 2 | 3][]>;
  add(a: Base & { filepath: string | string[]; parallel?: boolean }): Promise<void>;
  remove(a: Base & { filepath: string }): Promise<void>;
  commit(a: Base & { message: string; author: Person; committer?: Person; parent?: string[]; tree?: string; noUpdateBranch?: boolean; ref?: string }): Promise<string>;
  resolveRef(a: Base & { ref: string }): Promise<string>;
  writeRef(a: Base & { ref: string; value: string; force?: boolean; symbolic?: boolean }): Promise<void>;
  readCommit(a: Base & { oid: string }): Promise<CommitInfo>;
  readBlob(a: Base & { oid: string; filepath?: string }): Promise<{ oid: string; blob: Uint8Array }>;
  writeBlob(a: Base & { blob: Uint8Array }): Promise<string>;
  readTree(a: Base & { oid: string; filepath?: string }): Promise<{ oid: string; tree: TreeEntry[] }>;
  writeTree(a: Base & { tree: TreeEntry[] }): Promise<string>;
  hashBlob(a: { object: Uint8Array | string }): Promise<{ oid: string }>;
  findMergeBase(a: Base & { oids: string[] }): Promise<string[]>;
  isDescendent(a: Base & { oid: string; ancestor: string; depth?: number }): Promise<boolean>;
  log(a: Base & { ref?: string; filepath?: string; depth?: number; follow?: boolean; force?: boolean }): Promise<CommitInfo[]>;
  fetch(a: Base & {
    http: GitHttpClient;
    url: string;
    remote?: string;
    ref?: string;
    remoteRef?: string;
    singleBranch?: boolean;
    tags?: boolean;
    depth?: number;
    relative?: boolean;
    corsProxy?: string;
    onProgress?: Progress;
  }): Promise<{ fetchHead: string | null; defaultBranch: string | null }>;
  push(a: Base & {
    http: GitHttpClient;
    url: string;
    remote?: string;
    ref?: string;
    remoteRef?: string;
    corsProxy?: string;
    onProgress?: Progress;
  }): Promise<{ ok: boolean; error: string | null; refs: Record<string, { ok: boolean; error: string }> }>;
  getRemoteInfo2(a: { http: GitHttpClient; url: string; corsProxy?: string; forPush?: boolean }): Promise<{
    capabilities: Record<string, string | true>;
    refs?: { ref: string; oid: string; target?: string }[];
  }>;
}

export type SyncPhase = 'idle' | 'preparing' | 'committing' | 'fetching' | 'merging' | 'applying' | 'pushing';

export interface SyncProgress {
  phase: SyncPhase;
  /** Items done and total for the phase, when known. */
  loaded?: number;
  total?: number;
}

export interface ConflictRecord {
  /** The file that kept this device's text. */
  path: string;
  /** Where the other version was written. */
  copy: string;
  /** Device that wrote the other version. */
  from: string;
}

export interface SyncResult {
  /** Files changed on this device by incoming changes. */
  changedPaths: string[];
  /** Files committed from this device. */
  committed: number;
  /** True when this device's commits reached the remote. */
  pushed: boolean;
  conflicts: ConflictRecord[];
  fastForward: boolean;
  merged: boolean;
  durationMs: number;
  timings: Record<string, number>;
}

export interface ActivityRecord {
  at: number;
  device: string;
  ok: boolean;
  committed: number;
  received: number;
  conflicts: ConflictRecord[];
  durationMs: number;
  error?: string;
  trigger?: string;
}
