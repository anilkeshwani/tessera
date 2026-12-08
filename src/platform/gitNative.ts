/**
 * Native Git: the contract between the Electron main process (electron/git.ts) and the renderer.
 * The main process runs the system `git` binary. Every call names the vault by id; the repository is
 * the one that contains the vault folder, which may be a parent of it. Paths are relative to the
 * repository root with forward slashes unless a field says otherwise.
 */

/** The oldest Git that `GitService` works with (it needs `rev-parse --path-format=absolute`). */
export const MIN_GIT_VERSION = '2.31';

export interface GitRepoInfo {
  /** False when no git binary was found, or only one older than `MIN_GIT_VERSION`. */
  gitAvailable: boolean;
  /** The version found; with `gitAvailable` false, that of a Git too old to use. */
  gitVersion: string | null;
  /** Absolute path of the repository root, or null when the vault is not inside a repository. */
  root: string | null;
  /** The vault folder relative to the root: '' when they are the same, otherwise 'notes/' (with the trailing slash). */
  prefix: string;
}

/** One-letter codes as in `git status --porcelain=v2`: '.' unmodified, M, T, A, D, R, C, U. */
export type GitStatusCode = '.' | 'M' | 'T' | 'A' | 'D' | 'R' | 'C' | 'U';

export interface GitFileChange {
  path: string;
  /** The earlier path of a rename or copy. */
  origPath?: string;
  /** State of the index against HEAD. */
  index: GitStatusCode;
  /** State of the working tree against the index. */
  worktree: GitStatusCode;
  untracked: boolean;
  conflicted: boolean;
}

export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface GitStatus {
  /** Null on a detached HEAD. */
  branch: string | null;
  /** Null in a repository without commits. */
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** `git describe --tags --always --dirty`, or null without commits. */
  describe: string | null;
  /** An operation that is stopped midway and waits for continue or abort. */
  operation: GitOperation | null;
  stashCount: number;
  files: GitFileChange[];
}

export interface GitDiffRequest {
  /** 'worktree': index against working tree. 'staged': HEAD against index. 'head': HEAD against working tree. */
  kind: 'worktree' | 'staged' | 'head' | 'commit' | 'range' | 'stash';
  /** Limits the diff to these paths. Required for an untracked file, whose diff is its whole content as additions. */
  paths?: string[];
  /** For 'commit' (the commit against its first parent) and 'stash' (`stash@{n}`). */
  ref?: string;
  /** For 'range': `from..to`. */
  from?: string;
  to?: string;
  /** Context lines; default 3. */
  context?: number;
  ignoreWhitespace?: boolean;
}

export interface GitDiffResult {
  /** Unified diff text as `git diff` prints it, with rename detection on. */
  patch: string;
  /** True when the output hit the size limit and was cut at a file boundary. */
  truncated: boolean;
}

export interface GitCommit {
  hash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Seconds since the epoch. */
  authorDate: number;
  committerName: string;
  committerEmail: string;
  committerDate: number;
  subject: string;
  body: string;
  /** Decorations: 'HEAD', 'main', 'origin/main', 'tag: v1'. */
  refs: string[];
}

export interface GitLogRequest {
  /** Default 200. */
  limit?: number;
  skip?: number;
  /** All refs, as `git log --all`. */
  all?: boolean;
  /** A branch, tag or commit to start from; default HEAD. */
  ref?: string;
  /** History of one file, following renames. */
  path?: string;
  /** Only tagged commits, as `--tags --simplify-by-decoration`. */
  tagsOnly?: boolean;
  /** Matches subject and body, case-insensitive. */
  search?: string;
  author?: string;
}

export interface GitCommitFile {
  path: string;
  origPath?: string;
  status: GitStatusCode;
}

export interface GitCommitFiles {
  hash: string;
  subject: string;
  /** Seconds since the epoch. */
  authorDate: number;
  /** At most 500 repository-relative paths, including both sides of a rename. */
  paths: string[];
}

export interface GitBranch {
  name: string;
  remote: boolean;
  current: boolean;
  hash: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  subject: string;
  /** Seconds since the epoch. */
  date: number;
}

export interface GitTag {
  name: string;
  hash: string;
  annotated: boolean;
  subject: string;
  date: number;
}

export interface GitRemote {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface GitStash {
  /** Position in the stack: 0 is `stash@{0}`. */
  index: number;
  hash: string;
  message: string;
  branch: string | null;
  date: number;
}

export interface GitWorktree {
  /** Absolute path. */
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  /** True for the worktree this vault is in. */
  current: boolean;
}

export interface GitBlameLine {
  hash: string;
  author: string;
  /** Seconds since the epoch. */
  date: number;
  summary: string;
  /** 1-based line in the current file. */
  line: number;
}

export interface GitCommitOptions {
  message: string;
  amend?: boolean;
  /** Stage every change first, untracked files included (`git add -A`). */
  all?: boolean;
  signoff?: boolean;
  /** With amend: keep the message. */
  noEdit?: boolean;
}

export interface GitPushOptions {
  remote?: string;
  branch?: string;
  /** `--force-with-lease`. Plain force is never sent. */
  forceWithLease?: boolean;
  setUpstream?: boolean;
  tags?: boolean;
}

export interface GitPullOptions {
  rebase?: boolean;
  /** `git pull --all --prune`. */
  allPrune?: boolean;
}

/** What a failed call rejects with, serialized through IPC as `Error.message` = JSON of this. */
export interface GitErrorInfo {
  /** A stable code the UI can branch on. */
  code:
    | 'NO_GIT'
    | 'NO_REPO'
    | 'AUTH'
    | 'CONFLICT'
    | 'NON_FAST_FORWARD'
    | 'NO_UPSTREAM'
    | 'NOTHING_TO_COMMIT'
    | 'NO_IDENTITY'
    | 'LOCKED'
    | 'DIRTY_TREE'
    | 'PATCH_FAILED'
    | 'TIMEOUT'
    | 'INVALID'
    | 'FAILED';
  /** One line fit for a notice. */
  message: string;
  /** Git's stderr, trimmed. */
  detail: string;
}

/** Exposed as `window.tesseraNative.git`. Absent in the browser build. */
export interface NativeGit {
  repoInfo(id: string): Promise<GitRepoInfo>;
  /** `git init` in the vault folder. */
  init(id: string): Promise<GitRepoInfo>;
  status(id: string): Promise<GitStatus>;
  diff(id: string, req: GitDiffRequest): Promise<GitDiffResult>;
  /** Content of a file at a ref ('HEAD', a commit) or in the index (ref ''). Null when it does not exist there. */
  showFile(id: string, ref: string, path: string): Promise<string | null>;

  stage(id: string, paths: string[]): Promise<void>;
  stageAll(id: string): Promise<void>;
  unstage(id: string, paths: string[]): Promise<void>;
  unstageAll(id: string): Promise<void>;
  /** Restores tracked files from the index and deletes untracked ones (to the system trash where possible). */
  discard(id: string, paths: string[]): Promise<void>;
  /**
   * Applies a patch built from one hunk or from selected lines. 'index' stages it (`git apply --cached`);
   * with `reverse` it unstages. 'worktree' with `reverse` discards it from the working tree.
   */
  applyPatch(id: string, patch: string, opts: { target: 'index' | 'worktree'; reverse?: boolean }): Promise<void>;

  commit(id: string, opts: GitCommitOptions): Promise<{ hash: string }>;
  /** `git reset --soft HEAD~1`; returns the undone commit's message. */
  undoLastCommit(id: string): Promise<{ message: string }>;

  log(id: string, req: GitLogRequest): Promise<GitCommit[]>;
  /** First-parent history on HEAD, with merge paths against the first parent. Limit defaults to 30, maximum 200. */
  logFiles(id: string, req: { limit?: number }): Promise<GitCommitFiles[]>;
  /** A commit with its changed files (`git show --name-status`). */
  commitDetails(id: string, ref: string): Promise<{ commit: GitCommit; files: GitCommitFile[] }>;
  blame(id: string, path: string): Promise<GitBlameLine[]>;

  branches(id: string): Promise<GitBranch[]>;
  createBranch(id: string, name: string, opts?: { from?: string; checkout?: boolean }): Promise<void>;
  /** Checks out a branch, tag or commit. A remote branch creates a tracking branch. */
  checkout(id: string, ref: string): Promise<void>;
  renameBranch(id: string, from: string, to: string): Promise<void>;
  deleteBranch(id: string, name: string, opts?: { force?: boolean }): Promise<void>;
  merge(id: string, ref: string): Promise<void>;
  rebase(id: string, onto: string): Promise<void>;
  cherryPick(id: string, refs: string[]): Promise<void>;
  revert(id: string, ref: string): Promise<void>;
  /** Continues or aborts the stopped operation that `status.operation` names. */
  continueOperation(id: string): Promise<void>;
  abortOperation(id: string): Promise<void>;

  tags(id: string): Promise<GitTag[]>;
  createTag(id: string, name: string, opts?: { ref?: string; message?: string }): Promise<void>;
  deleteTag(id: string, name: string): Promise<void>;

  remotes(id: string): Promise<GitRemote[]>;
  addRemote(id: string, name: string, url: string): Promise<void>;
  removeRemote(id: string, name: string): Promise<void>;
  setRemoteUrl(id: string, name: string, url: string): Promise<void>;

  fetch(id: string, opts?: { remote?: string; all?: boolean; prune?: boolean }): Promise<void>;
  pull(id: string, opts?: GitPullOptions): Promise<void>;
  push(id: string, opts?: GitPushOptions): Promise<void>;

  stashes(id: string): Promise<GitStash[]>;
  stashPush(id: string, opts?: { message?: string; includeUntracked?: boolean; keepIndex?: boolean }): Promise<void>;
  stashApply(id: string, index: number): Promise<void>;
  stashPop(id: string, index: number): Promise<void>;
  stashDrop(id: string, index: number): Promise<void>;

  worktrees(id: string): Promise<GitWorktree[]>;
  /** `path` is absolute and chosen by the user in a folder dialog shown by the main process when omitted. Null on cancel. */
  worktreeAdd(id: string, opts: { path?: string; ref?: string; newBranch?: string }): Promise<GitWorktree | null>;
  worktreeRemove(id: string, path: string, opts?: { force?: boolean }): Promise<void>;
  worktreePrune(id: string): Promise<void>;
  worktreeRepair(id: string): Promise<void>;

  /** Fires after any change inside the repository's git directory (a commit from a terminal, a fetch), debounced. */
  onChange(cb: (vaultId: string) => void): () => void;
}
