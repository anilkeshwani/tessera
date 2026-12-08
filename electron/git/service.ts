import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GitBlameLine,
  GitBranch,
  GitCommit,
  GitCommitFile,
  GitCommitFiles,
  GitCommitOptions,
  GitDiffRequest,
  GitDiffResult,
  GitLogRequest,
  GitOperation,
  GitPullOptions,
  GitPushOptions,
  GitRemote,
  GitRepoInfo,
  GitStash,
  GitStatus,
  GitTag,
  GitWorktree,
} from '../../src/platform/gitNative';
import { GitError, invalid } from './errors';
import { BRANCH_FORMAT, LOG_FILES_FORMAT, LOG_FORMAT, parseBlame, parseBranches, parseLog, parseLogFiles, parseNameStatus, parseStashes, parseStatusV2, parseTags, parseWorktrees, STASH_FORMAT, TAG_FORMAT } from './parse';
import { findGit, GitRunner, type FoundGit, type RunKind, type RunOptions, type RunResult } from './runner';
import * as v from './validate';

export const DIFF_LIMIT_BYTES = 8 * 1024 * 1024;
const SHOW_LIMIT_BYTES = 50 * 1024 * 1024;
const PATCH_LIMIT_CHARS = 50 * 1024 * 1024;
const MAX_ARGV_PATHS = 5000;
export const CHANGE_DEBOUNCE_MS = 300;

export interface GitServiceDeps {
  /** Absolute folder of a vault id; throws for an unknown id. */
  vaultPath(id: string): string;
  /** Moves a file to the system trash. Without it, discarded untracked files are deleted. */
  trash?(abs: string): Promise<void>;
  /** Folder dialog for a new worktree; null on cancel. */
  chooseFolder?(): Promise<string | null>;
  /** Extra environment for every git run (tests isolate config with it). */
  env?: Record<string, string>;
  findGit?(): Promise<FoundGit | null>;
  /** Called with every git child as it starts (the remote server stops them on cancel and exit). */
  onSpawn?(child: ChildProcess, kind: RunKind): void;
  /**
   * How `watch` observes the git dir. `recursive` (default) is one recursive `fs.watch`. `poll` is for
   * Linux servers: non-recursive watches on the git dir and `refs/heads` plus a stat poll of the files
   * Git rewrites, because a recursive watch there takes one inotify watch per object folder.
   */
  watchMode?: 'recursive' | 'poll';
  /** Interval of the `poll` mode's stat poll; default 5000 ms. */
  pollMs?: number;
}

/** The oldest Git this service works with (`rev-parse --path-format=absolute`). */
export const MIN_GIT_VERSION = '2.31';

/** True when `version` (as `git --version` prints it, e.g. `2.43.0` or `2.39.3.windows.1`) is older than `min`. */
export function gitVersionOlderThan(version: string, min = MIN_GIT_VERSION): boolean {
  const parse = (v: string) => v.split('.').slice(0, 2).map((n) => Number.parseInt(n, 10) || 0);
  const [a1 = 0, a2 = 0] = parse(version);
  const [b1 = 0, b2 = 0] = parse(min);
  return a1 < b1 || (a1 === b1 && a2 < b2);
}

interface Repo {
  root: string;
  prefix: string;
  /** This worktree's git dir: HEAD, index and stopped-operation markers live here. */
  gitDir: string;
  /** Shared by all worktrees: refs, objects, config, stash. */
  commonDir: string;
}

interface Watch {
  subscribers: Set<() => void>;
  stop: () => void;
}

/** Files in the git dir whose change means status or history may differ. */
const POLLED = ['HEAD', 'index', 'packed-refs', 'FETCH_HEAD', 'ORIG_HEAD'] as const;
const WATCHED_TOP = new Set(['HEAD', 'index', 'FETCH_HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'packed-refs']);

function watchedName(rel: string): boolean {
  const top = rel.split('/')[0];
  if (rel.endsWith('.lock')) return false;
  return WATCHED_TOP.has(rel) || top === 'refs' || top === 'rebase-merge' || top === 'rebase-apply' || rel === 'logs/refs/stash' || (top === 'worktrees' && WATCHED_TOP.has(rel.split('/')[2] ?? ''));
}

/** Pathspec magic that turns off globbing, so a file named `*.md` matches only itself. */
const lit = (p: string) => `:(literal)${p}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GitService {
  private git: Promise<GitRunner | null> | null = null;
  private tooOld: string | null = null;
  private found: FoundGit | null = null;
  private repos = new Map<string, Promise<Repo | null>>();
  private queues = new Map<string, Promise<unknown>>();
  /** Bumped by every write and every outside change, so a status read never reports older state than its caller expects. */
  private generation = new Map<string, number>();
  private inflightStatus = new Map<string, { gen: number; p: Promise<GitStatus> }>();
  private describeCache = new Map<string, { head: string; value: string }>();
  private watches = new Map<string, Watch>();
  private driverCache = new Map<string, { mtime: string; args: string[] }>();

  constructor(private deps: GitServiceDeps) {}

  // ---- plumbing --------------------------------------------------------------------------

  private runner(): Promise<GitRunner | null> {
    return (this.git ??= (this.deps.findGit ?? findGit)().then((f) => {
      this.found = f;
      // Checked once, here, so every caller sees an old Git as no Git, with the version named in the message.
      if (f && gitVersionOlderThan(f.version)) {
        this.tooOld = f.version;
        return null;
      }
      return f ? new GitRunner(f.bin, this.deps.env, this.deps.onSpawn && ((c, k) => this.deps.onSpawn!(c, k))) : null;
    }));
  }

  private async need(): Promise<GitRunner> {
    const r = await this.runner();
    if (!r) {
      if (this.tooOld) throw new GitError('NO_GIT', `Git ${this.tooOld} is too old. Tessera needs Git ${MIN_GIT_VERSION} or newer.`);
      throw new GitError('NO_GIT', 'Git is not installed. Install the Xcode command line tools or Git from git-scm.com.');
    }
    return r;
  }

  private vaultDir(id: unknown): string {
    return this.deps.vaultPath(v.str(id, 'Vault id'));
  }

  private discover(dir: string): Promise<Repo | null> {
    const cached = this.repos.get(dir);
    if (cached) return cached;
    const p = (async (): Promise<Repo | null> => {
      const git = await this.need();
      let out: string;
      try {
        out = await git.text({ cwd: dir, kind: 'read', args: ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', '--show-prefix'] });
      } catch (e) {
        if (e instanceof GitError && (e.code === 'NO_REPO' || /must be run in a work tree|not a git repository/i.test(e.detail))) return null;
        throw e;
      }
      const [root, gitDir, commonDir, prefix = ''] = out.split('\n');
      if (!root || !gitDir) return null;
      return { root, gitDir, commonDir: commonDir || gitDir, prefix };
    })();
    this.repos.set(dir, p);
    // Only a found repository is cached: a vault without one may get one from a terminal at any time.
    p.then(
      (r) => !r && this.repos.get(dir) === p && this.repos.delete(dir),
      () => this.repos.get(dir) === p && this.repos.delete(dir),
    );
    return p;
  }

  private async repo(id: unknown): Promise<Repo> {
    const dir = this.vaultDir(id);
    let r = await this.discover(dir);
    if (r && !fs.existsSync(r.gitDir)) {
      this.repos.delete(dir);
      r = await this.discover(dir);
    }
    if (!r) throw new GitError('NO_REPO', 'The vault is not in a Git repository.');
    return r;
  }

  /**
   * In a vault that Sync manages, isomorphic-git shares the index. It writes entries with zeroed inode
   * and ctime, so git compares only mtime and size, and it misreads split and version 4 indexes, so git
   * keeps writing a plain version 2 index there.
   */
  private syncConfig(r: Repo): string[] {
    return fs.existsSync(path.join(r.gitDir, 'tessera-sync', 'config.json'))
      ? ['core.checkStat=minimal', 'core.trustctime=false', 'core.splitIndex=false', 'index.version=2', 'feature.manyFiles=false']
      : [];
  }

  private async run(r: Repo, kind: RunKind, args: string[], o: Partial<RunOptions> = {}): Promise<RunResult> {
    const git = await this.need();
    const drivers = kind === 'read' ? await this.localDriverOverrides(r) : [];
    return git.run({ cwd: r.root, kind, args, ...o, config: [...this.syncConfig(r), ...drivers, ...(o.config ?? [])] });
  }

  /**
   * Reads run on any vault the moment it opens, so a downloaded repository must not run programs from
   * its own config. Filters defined in the repository's local or worktree config (includes followed) are
   * blanked for reads; a name defined only in global or system config (git-lfs) keeps working. Diff drivers need no override because every diff,
   * log, show and blame read passes --no-ext-diff and --no-textconv (an empty textconv makes git fail).
   * Writes keep filters and hooks: commit, checkout and pull are user actions, as in a terminal.
   */
  private async localDriverOverrides(r: Repo): Promise<string[]> {
    const cfg = path.join(r.commonDir, 'config');
    const stamp = async (f: string) => {
      const st = await fs.promises.stat(f).catch(() => null);
      return st ? `${st.dev}.${st.ino}.${st.size}.${st.mtimeMs}` : '0';
    };
    // Each worktree has its own config.worktree, so the list is cached per worktree.
    const cacheKey = `${r.commonDir}\0${r.gitDir}`;
    // config.worktree applies when extensions.worktreeConfig is set; it lives in this worktree's git dir.
    const mtime = (await stamp(cfg)) + ':' + (await stamp(path.join(r.gitDir, 'config.worktree'))) + ':' + (await stamp(path.join(r.commonDir, 'config.worktree')));
    const c = this.driverCache.get(cacheKey);
    if (c && c.mtime === mtime) return c.args;
    const git = await this.need();
    const res = await git.run({
      cwd: r.root,
      kind: 'read',
      args: ['config', '--includes', '--show-scope', '--name-only', '-z', '--get-regexp', '^(filter\\..*\\.(clean|smudge|process)|include\\.path|includeif\\..*\\.path)$'],
      okCodes: [0, 1],
    });
    const names = new Set<string>();
    let includes = false;
    const parts = res.stdout.toString('utf8').split('\0');
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const scope = parts[i];
      const key = parts[i + 1];
      // Global and system config belong to the user (git-lfs); every other scope comes with the repository.
      if (scope === 'global' || scope === 'system') continue;
      if (!key.toLowerCase().startsWith('filter.')) {
        includes = true;
        continue;
      }
      const name = key.slice('filter.'.length, key.lastIndexOf('.'));
      if (!name || /[\n\r=\0]/.test(name)) throw new GitError('FAILED', 'The repository config defines a filter Tessera cannot safely ignore.', key);
      names.add(name);
    }
    const args = [...names].flatMap((n) => [`filter.${n}.clean=`, `filter.${n}.smudge=`, `filter.${n}.process=`, `filter.${n}.required=false`]);
    // An included file can change without touching the files stamped above, so such repositories are listed on every read.
    if (includes) this.driverCache.delete(cacheKey);
    else this.driverCache.set(cacheKey, { mtime, args });
    return args;
  }

  private async read(r: Repo, args: string[], o: Partial<RunOptions> = {}): Promise<string> {
    return (await this.run(r, 'read', args, o)).stdout.toString('utf8');
  }

  /** Writes to one repository run one at a time; a failure on a busy index.lock is retried briefly. */
  private write<T>(r: Repo, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(r.commonDir) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      this.guardSync(r);
      try {
        await this.keepIndexReadableBySync(r);
        return await fn();
      } finally {
        this.bump(r);
      }
    });
    this.queues.set(r.commonDir, next);
    void next.finally(() => this.queues.get(r.commonDir) === next && this.queues.delete(r.commonDir)).catch(() => {});
    return next;
  }

  private async w(r: Repo, args: string[], o: Partial<RunOptions> = {}, kind: RunKind = 'write'): Promise<RunResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.run(r, kind, args, o);
      } catch (e) {
        // A held index.lock fails the command before it changes anything, so retrying is safe.
        if (attempt < 3 && e instanceof GitError && e.code === 'LOCKED' && /index\.lock.*File exists/is.test(e.detail)) {
          await sleep(250 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
  }

  /** Sync journals its working-tree update; a Git write in that window would race it. */
  private guardSync(r: Repo): void {
    const dir = path.join(r.gitDir, 'tessera-sync');
    if (fs.existsSync(path.join(dir, 'config.json')) && fs.existsSync(path.join(dir, 'journal.json'))) {
      throw new GitError('LOCKED', 'Sync is updating this vault. Try again when it finishes.');
    }
  }

  /** isomorphic-git fails on a version 4 index and misreads a split one, so a Sync vault's index is turned back into plain version 2. */
  private async keepIndexReadableBySync(r: Repo): Promise<void> {
    if (!fs.existsSync(path.join(r.gitDir, 'tessera-sync', 'config.json'))) return;
    const head = Buffer.alloc(8);
    const fd = await fs.promises.open(path.join(r.gitDir, 'index'), 'r').catch(() => null);
    if (!fd) return;
    try {
      await fd.read(head, 0, 8, 0);
    } finally {
      await fd.close();
    }
    const version = head.readUInt32BE(4);
    const split = (await fs.promises.readdir(r.gitDir)).some((n) => n.startsWith('sharedindex.'));
    if (version > 3) await this.w(r, ['update-index', '--index-version', '2']);
    if (split) await this.w(r, ['update-index', '--no-split-index']);
  }

  /** Drops cached status state after a change the service did not see, such as an edit of a tracked file. */
  async markChanged(id: string): Promise<void> {
    try {
      this.bump(await this.repo(id));
    } catch {
      // No repository or no Git: nothing is cached.
    }
  }

  private bump(r: Repo): void {
    this.generation.set(r.commonDir, (this.generation.get(r.commonDir) ?? 0) + 1);
    this.describeCache.delete(r.gitDir);
  }

  // ---- repository ------------------------------------------------------------------------

  async repoInfo(id: string): Promise<GitRepoInfo> {
    const dir = this.vaultDir(id);
    const git = await this.runner();
    if (!git) return { gitAvailable: false, gitVersion: this.tooOld, root: null, prefix: '' };
    const r = await this.discover(dir);
    return { gitAvailable: true, gitVersion: this.found?.version ?? null, root: r?.root ?? null, prefix: r?.prefix ?? '' };
  }

  async init(id: string): Promise<GitRepoInfo> {
    const dir = this.vaultDir(id);
    const git = await this.need();
    await git.run({ cwd: dir, kind: 'write', args: ['init', '--quiet'] });
    this.repos.delete(dir);
    return this.repoInfo(id);
  }

  async status(id: string): Promise<GitStatus> {
    const r = await this.repo(id);
    const gen = this.generation.get(r.commonDir) ?? 0;
    const cur = this.inflightStatus.get(r.gitDir);
    if (cur && cur.gen === gen) return cur.p;
    const p = this.readStatus(r);
    this.inflightStatus.set(r.gitDir, { gen, p });
    void p.finally(() => this.inflightStatus.get(r.gitDir)?.p === p && this.inflightStatus.delete(r.gitDir)).catch(() => {});
    return p;
  }

  private async readStatus(r: Repo): Promise<GitStatus> {
    const [out, stashCount] = await Promise.all([
      this.read(r, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--find-renames', '--ignore-submodules=dirty']),
      this.stashCount(r),
    ]);
    const st = parseStatusV2(out);
    const dirty = st.files.some((f) => !f.untracked);
    return {
      branch: st.branch,
      head: st.head,
      upstream: st.upstream,
      ahead: st.ahead,
      behind: st.behind,
      describe: st.head ? `${await this.describe(r, st.head)}${dirty ? '-dirty' : ''}` : null,
      operation: this.operation(r),
      stashCount,
      files: st.files,
    };
  }

  /** `describe --tags --always`; '-dirty' comes from the status already read, which saves a second scan of the tree. */
  private async describe(r: Repo, head: string): Promise<string> {
    const c = this.describeCache.get(r.gitDir);
    if (c && c.head === head) return c.value;
    const value = (await this.read(r, ['describe', '--tags', '--always'])).trim();
    this.describeCache.set(r.gitDir, { head, value });
    return value;
  }

  private operation(r: Repo): GitOperation | null {
    const has = (n: string) => fs.existsSync(path.join(r.gitDir, n));
    if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
    if (has('MERGE_HEAD')) return 'merge';
    if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
    if (has('REVERT_HEAD')) return 'revert';
    if (has('BISECT_LOG')) return 'bisect';
    return null;
  }

  private async stashCount(r: Repo): Promise<number> {
    try {
      const text = await fs.promises.readFile(path.join(r.commonDir, 'logs', 'refs', 'stash'), 'utf8');
      let n = 0;
      for (const line of text.split('\n')) if (line) n++;
      return n;
    } catch {
      return 0;
    }
  }

  private async hasHead(r: Repo): Promise<boolean> {
    const res = await this.run(r, 'read', ['rev-parse', '--verify', '--quiet', 'HEAD'], { okCodes: [0, 1, 128] });
    return res.code === 0;
  }

  // ---- diff ------------------------------------------------------------------------------

  async diff(id: string, reqIn: GitDiffRequest): Promise<GitDiffResult> {
    const r = await this.repo(id);
    const req = v.obj<GitDiffRequest>(reqIn);
    const paths = req.paths === undefined ? [] : v.repoPaths(req.paths, true);
    if (paths.length > MAX_ARGV_PATHS) throw invalid('Too many paths for one diff.');
    const context = req.context === undefined ? 3 : v.nonNegInt(req.context, 'Context');
    const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--no-relative', '-M', `-U${context}`, '--ignore-submodules=dirty'];
    if (req.ignoreWhitespace === true) flags.push('-w');
    let revs: string[];
    let cmd = 'diff';
    let withUntracked = false;
    switch (req.kind) {
      case 'worktree':
        revs = [];
        withUntracked = true;
        break;
      case 'staged':
        revs = ['--cached'];
        break;
      case 'head':
        revs = [(await this.hasHead(r)) ? 'HEAD' : await this.emptyTree(r)];
        withUntracked = true;
        break;
      case 'commit':
        cmd = 'show';
        flags.unshift('--format=', '--diff-merges=first-parent', '--no-show-signature');
        revs = [v.ref(req.ref, 'Commit')];
        break;
      case 'range':
        revs = [v.ref(req.from, 'From'), v.ref(req.to, 'To')];
        break;
      case 'stash': {
        const s = v.str(req.ref, 'Stash');
        if (!/^stash@\{\d+\}$/.test(s)) throw invalid('Stash must be stash@{n}.');
        revs = [`${s}^1`, s];
        break;
      }
      default:
        throw invalid('Unknown diff kind.');
    }
    let untracked: string[] = [];
    let tracked = paths;
    if (withUntracked && paths.length) {
      const others = new Set((await this.read(r, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0'));
      untracked = paths.filter((p) => others.has(p));
      tracked = paths.filter((p) => !others.has(p));
    }
    let budget = DIFF_LIMIT_BYTES;
    const parts: string[] = [];
    let truncated = false;
    if (tracked.length || !paths.length) {
      const res = await this.run(r, 'read', [cmd, ...flags, ...revs, '--', ...tracked.map(lit)], { maxBytes: budget });
      parts.push(res.stdout.toString('utf8'));
      budget -= res.stdout.length;
      truncated = res.truncated;
    }
    for (const p of untracked) {
      if (truncated) break;
      if (!(await this.safeAbs(r, p, 'file'))) continue;
      const res = await this.run(r, 'read', ['diff', '--no-index', ...flags, '--', '/dev/null', p], { okCodes: [0, 1], maxBytes: budget });
      if (res.truncated || res.stdout.length > budget) {
        truncated = true;
        break;
      }
      parts.push(res.stdout.toString('utf8'));
      budget -= res.stdout.length;
    }
    return { patch: parts.join(''), truncated };
  }

  private async emptyTree(r: Repo): Promise<string> {
    return (await this.read(r, ['hash-object', '-t', 'tree', '/dev/null'])).trim();
  }

  /**
   * Absolute path of a repository file that is safe to read or delete outside git: its parent folder,
   * with symlinks resolved, is inside the root, and the last component is never followed.
   */
  private async safeAbs(r: Repo, rel: string, want: 'file' | 'any'): Promise<string | null> {
    const root = await fs.promises.realpath(r.root);
    const abs = path.join(r.root, rel);
    let parent: string;
    try {
      parent = await fs.promises.realpath(path.dirname(abs));
    } catch {
      return null;
    }
    if (parent !== root && !parent.startsWith(root + path.sep)) throw invalid(`Path "${rel}" leaves the repository.`);
    const real = path.join(parent, path.basename(abs));
    const st = await fs.promises.lstat(real).catch(() => null);
    if (!st) return null;
    if (want === 'file' && !st.isFile() && !st.isSymbolicLink()) return null;
    return real;
  }

  async showFile(id: string, refIn: string, pathIn: string): Promise<string | null> {
    const r = await this.repo(id);
    const p = v.repoPath(pathIn);
    const spec = refIn === '' ? `:0:${p}` : `${v.ref(refIn)}:${p}`;
    const res = await this.run(r, 'read', ['cat-file', 'blob', spec], { okCodes: [0, 1, 128], maxBytes: SHOW_LIMIT_BYTES });
    if (res.truncated) throw invalid('The file is too large to show.');
    if (res.code !== 0) return null;
    return res.stdout.toString('utf8');
  }

  // ---- staging ---------------------------------------------------------------------------

  /** Path lists go through stdin, so ten thousand paths never hit the argv size limit. */
  private pathspecs(paths: string[]): { args: string[]; stdin: string } {
    return { args: ['--pathspec-from-file=-', '--pathspec-file-nul'], stdin: paths.map(lit).join('\0') };
  }

  async stage(id: string, pathsIn: string[]): Promise<void> {
    const r = await this.repo(id);
    const ps = this.pathspecs(v.repoPaths(pathsIn));
    await this.write(r, () => this.w(r, ['add', '-A', ...ps.args], { stdin: ps.stdin }));
  }

  async stageAll(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, () => this.w(r, ['add', '-A']));
  }

  async unstage(id: string, pathsIn: string[]): Promise<void> {
    const r = await this.repo(id);
    const ps = this.pathspecs(v.repoPaths(pathsIn));
    await this.write(r, async () => {
      if (await this.hasHead(r)) await this.w(r, ['reset', '-q', ...ps.args], { stdin: ps.stdin });
      else await this.w(r, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', ...ps.args], { stdin: ps.stdin });
    });
  }

  async unstageAll(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, async () => {
      if (await this.hasHead(r)) await this.w(r, ['reset', '-q']);
      else await this.w(r, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '.']);
    });
  }

  async discard(id: string, pathsIn: string[]): Promise<void> {
    const r = await this.repo(id);
    const paths = v.repoPaths(pathsIn);
    await this.write(r, async () => {
      const [cachedOut, othersOut] = await Promise.all([this.read(r, ['ls-files', '-z', '--cached']), this.read(r, ['ls-files', '-z', '--others', '--exclude-standard'])]);
      const cached = new Set(cachedOut.split('\0'));
      const others = new Set(othersOut.split('\0'));
      const tracked = paths.filter((p) => cached.has(p));
      const untracked = paths.filter((p) => others.has(p));
      if (tracked.length) {
        const ps = this.pathspecs(tracked);
        await this.w(r, ['checkout', ...ps.args, '--'], { stdin: ps.stdin });
      }
      for (const p of untracked) {
        const abs = await this.safeAbs(r, p, 'any');
        if (!abs) continue;
        try {
          if (!this.deps.trash) throw new Error('no trash');
          await this.deps.trash(abs);
        } catch {
          await fs.promises.rm(abs, { force: true, recursive: false });
        }
      }
    });
  }

  async applyPatch(id: string, patch: string, optsIn: { target: 'index' | 'worktree'; reverse?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const text = v.str(patch, 'Patch');
    if (!text.trim()) throw invalid('The patch is empty.');
    if (text.length > PATCH_LIMIT_CHARS) throw invalid('The patch is too large.');
    const opts = v.obj<{ target: 'index' | 'worktree'; reverse?: boolean }>(optsIn);
    if (opts.target !== 'index' && opts.target !== 'worktree') throw invalid('Patch target must be index or worktree.');
    const args = ['apply', '--whitespace=nowarn', '--recount'];
    if (opts.target === 'index') args.push('--cached');
    if (opts.reverse === true) args.push('-R');
    args.push('-');
    await this.write(r, async () => {
      try {
        await this.w(r, args, { stdin: text.endsWith('\n') ? text : `${text}\n` });
      } catch (e) {
        if (e instanceof GitError && e.code !== 'LOCKED' && e.code !== 'TIMEOUT') throw new GitError('PATCH_FAILED', 'The change no longer applies. Refresh and try again.', e.detail);
        throw e;
      }
    });
  }

  // ---- commits ---------------------------------------------------------------------------

  async commit(id: string, optsIn: GitCommitOptions): Promise<{ hash: string }> {
    const r = await this.repo(id);
    const o = v.obj<GitCommitOptions>(optsIn);
    const keep = o.amend === true && o.noEdit === true;
    const message = keep ? '' : (v.optText(o.message, 'Message') ?? '');
    if (!keep && !message.trim()) throw invalid('Write a commit message first.');
    const args = ['commit', '--quiet'];
    if (o.amend === true) args.push('--amend');
    if (o.signoff === true) args.push('--signoff');
    args.push(...(keep ? ['--no-edit'] : ['-F', '-']));
    return this.write(r, async () => {
      if (o.all === true) await this.w(r, ['add', '-A']);
      await this.w(r, args, { stdin: keep ? undefined : message, timeoutMs: 120_000 });
      return { hash: (await this.read(r, ['rev-parse', 'HEAD'])).trim() };
    });
  }

  async undoLastCommit(id: string): Promise<{ message: string }> {
    const r = await this.repo(id);
    return this.write(r, async () => {
      if (!(await this.hasHead(r))) throw invalid('There is no commit to undo.');
      const message = (await this.read(r, ['log', '-1', '--format=%B', '--no-show-signature', 'HEAD', '--'])).replace(/\n+$/, '');
      const parent = await this.run(r, 'read', ['rev-parse', '--verify', '--quiet', 'HEAD^'], { okCodes: [0, 1, 128] });
      // A root commit has no parent to reset to; deleting the branch ref keeps the index as staged changes.
      if (parent.code === 0) await this.w(r, ['reset', '--soft', 'HEAD~1']);
      else await this.w(r, ['update-ref', '-d', 'HEAD']);
      return { message };
    });
  }

  // ---- history ---------------------------------------------------------------------------

  async log(id: string, reqIn: GitLogRequest): Promise<GitCommit[]> {
    const r = await this.repo(id);
    const req = v.obj<GitLogRequest>(reqIn);
    const limit = req.limit === undefined ? 200 : Math.max(1, v.nonNegInt(req.limit, 'Limit'));
    const skip = req.skip === undefined ? 0 : v.nonNegInt(req.skip, 'Skip');
    const args = ['log', '-z', `--format=${LOG_FORMAT}`, '--no-show-signature', '--no-color', '--date-order', `--max-count=${limit}`, `--skip=${skip}`];
    const search = v.optText(req.search, 'Search', 1000);
    const author = v.optText(req.author, 'Author', 1000);
    if (search || author) args.push('--fixed-strings', '--regexp-ignore-case');
    if (search) args.push(`--grep=${search}`);
    if (author) args.push(`--author=${author}`);
    if (req.tagsOnly === true) args.push('--tags', '--decorate-refs=refs/tags/', '--simplify-by-decoration');
    else if (req.all === true) args.push('--exclude=refs/stash', '--all');
    else {
      const ref = v.optRef(req.ref);
      if (!ref && !(await this.hasHead(r))) return [];
      args.push(ref ?? 'HEAD');
    }
    args.push('--');
    if (req.path !== undefined && req.path !== null && req.path !== '') {
      args.splice(1, 0, '--follow');
      args.push(lit(v.repoPath(req.path)));
    }
    const commits = parseLog(await this.read(r, args));
    // Simplification keeps a root commit as a boundary even without a tag.
    return req.tagsOnly === true ? commits.filter((c) => c.refs.some((x) => x.startsWith('tag: '))) : commits;
  }

  async logFiles(id: string, reqIn: { limit?: number }): Promise<GitCommitFiles[]> {
    const req = v.obj<{ limit?: number }>(reqIn);
    const limit = req.limit === undefined ? 30 : v.nonNegInt(req.limit, 'Limit');
    if (limit < 1 || limit > 200) throw invalid('Limit must be an integer from 1 to 200.');
    const r = await this.repo(id);
    const args = ['log', '-n', String(limit), '--name-only', '-z', `--format=${LOG_FILES_FORMAT}`, '--root', '--first-parent', '-m', '--no-renames', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--'];
    try {
      return parseLogFiles(await this.read(r, args));
    } catch (e) {
      if (e instanceof GitError && /your current branch .* does not have any commits yet/.test(e.detail)) return [];
      throw e;
    }
  }

  async commitDetails(id: string, refIn: string): Promise<{ commit: GitCommit; files: GitCommitFile[] }> {
    const r = await this.repo(id);
    const ref = v.ref(refIn);
    const [logOut, filesOut] = await Promise.all([
      this.read(r, ['log', '-1', '-z', `--format=${LOG_FORMAT}`, '--no-show-signature', ref, '--']),
      this.read(r, ['show', '--format=', '-z', '--name-status', '-M', '--diff-merges=first-parent', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--no-relative', ref, '--']),
    ]);
    const [commit] = parseLog(logOut);
    if (!commit) throw invalid(`Unknown commit ${ref}.`);
    return { commit, files: parseNameStatus(filesOut) };
  }

  async blame(id: string, pathIn: string): Promise<GitBlameLine[]> {
    const r = await this.repo(id);
    const p = v.repoPath(pathIn);
    // A configured ignore-revs file that does not exist would make every blame fail.
    return parseBlame(await this.read(r, ['blame', '--porcelain', '--no-textconv', '--', p], { config: ['blame.ignoreRevsFile='] }));
  }

  // ---- branches --------------------------------------------------------------------------

  async branches(id: string): Promise<GitBranch[]> {
    const r = await this.repo(id);
    return parseBranches(await this.read(r, ['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes']));
  }

  private async checkRefFormat(r: Repo, full: string[], what: string): Promise<void> {
    const res = await this.run(r, 'read', ['check-ref-format', ...full], { okCodes: [0, 1, 128] });
    if (res.code !== 0) throw invalid(`"${full[full.length - 1]}" is not a valid ${what}.`);
  }

  private async refExists(r: Repo, full: string): Promise<boolean> {
    return (await this.run(r, 'read', ['show-ref', '--verify', '--quiet', full], { okCodes: [0, 1, 128] })).code === 0;
  }

  async createBranch(id: string, nameIn: string, optsIn?: { from?: string; checkout?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const name = v.name(nameIn, 'Branch name');
    const o = v.obj<{ from?: string; checkout?: boolean }>(optsIn);
    const from = v.optRef(o.from);
    await this.checkRefFormat(r, ['--branch', name], 'branch name');
    await this.write(r, async () => {
      if (o.checkout === true) await this.w(r, ['checkout', '-b', name, ...(from ? [from] : []), '--']);
      else await this.w(r, ['branch', name, ...(from ? [from] : [])]);
    });
  }

  async checkout(id: string, refIn: string): Promise<void> {
    const r = await this.repo(id);
    const ref = v.ref(refIn);
    await this.write(r, async () => {
      if (!(await this.refExists(r, `refs/heads/${ref}`)) && (await this.refExists(r, `refs/remotes/${ref}`))) {
        const local = ref.slice(ref.indexOf('/') + 1);
        if (await this.refExists(r, `refs/heads/${local}`)) await this.w(r, ['checkout', local, '--']);
        else await this.w(r, ['checkout', '--track', ref, '--']);
        return;
      }
      await this.w(r, ['checkout', ref, '--']);
    });
  }

  async renameBranch(id: string, fromIn: string, toIn: string): Promise<void> {
    const r = await this.repo(id);
    const from = v.name(fromIn, 'Branch name');
    const to = v.name(toIn, 'New branch name');
    await this.checkRefFormat(r, ['--branch', to], 'branch name');
    await this.write(r, () => this.w(r, ['branch', '-m', from, to]));
  }

  async deleteBranch(id: string, nameIn: string, optsIn?: { force?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const name = v.name(nameIn, 'Branch name');
    await this.write(r, () => this.w(r, ['branch', v.obj<{ force?: boolean }>(optsIn).force === true ? '-D' : '-d', name]));
  }

  async merge(id: string, refIn: string): Promise<void> {
    const r = await this.repo(id);
    const ref = v.ref(refIn);
    await this.write(r, () => this.w(r, ['merge', '--no-edit', ref]));
  }

  async rebase(id: string, ontoIn: string): Promise<void> {
    const r = await this.repo(id);
    const onto = v.ref(ontoIn);
    await this.write(r, () => this.w(r, ['rebase', onto]));
  }

  async cherryPick(id: string, refsIn: string[]): Promise<void> {
    const r = await this.repo(id);
    if (!Array.isArray(refsIn) || !refsIn.length) throw invalid('Choose at least one commit.');
    const refs = refsIn.map((x) => v.ref(x, 'Commit'));
    await this.write(r, () => this.w(r, ['cherry-pick', ...refs]));
  }

  async revert(id: string, refIn: string): Promise<void> {
    const r = await this.repo(id);
    const ref = v.ref(refIn, 'Commit');
    await this.write(r, () => this.w(r, ['revert', '--no-edit', ref]));
  }

  async continueOperation(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, async () => {
      const op = this.operation(r);
      if (!op) throw invalid('No operation is waiting to continue.');
      if (op === 'bisect') throw invalid('Bisect continues from the terminal; it can only be reset here.');
      await this.w(r, [op, '--continue']);
    });
  }

  async abortOperation(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, async () => {
      const op = this.operation(r);
      if (!op) throw invalid('No operation is waiting to abort.');
      await this.w(r, op === 'bisect' ? ['bisect', 'reset'] : [op, '--abort']);
    });
  }

  // ---- tags ------------------------------------------------------------------------------

  async tags(id: string): Promise<GitTag[]> {
    const r = await this.repo(id);
    return parseTags(await this.read(r, ['for-each-ref', '--sort=-creatordate', `--format=${TAG_FORMAT}`, 'refs/tags']));
  }

  async createTag(id: string, nameIn: string, optsIn?: { ref?: string; message?: string }): Promise<void> {
    const r = await this.repo(id);
    const name = v.name(nameIn, 'Tag name');
    const o = v.obj<{ ref?: string; message?: string }>(optsIn);
    const ref = v.optRef(o.ref);
    const message = v.optText(o.message, 'Message');
    await this.checkRefFormat(r, [`refs/tags/${name}`], 'tag name');
    await this.write(r, () => this.w(r, ['tag', ...(message ? ['-a', '-F', '-'] : []), name, ...(ref ? [ref] : [])], { stdin: message }));
  }

  async deleteTag(id: string, nameIn: string): Promise<void> {
    const r = await this.repo(id);
    const name = v.name(nameIn, 'Tag name');
    await this.write(r, () => this.w(r, ['tag', '-d', name]));
  }

  // ---- remotes ---------------------------------------------------------------------------

  async remotes(id: string): Promise<GitRemote[]> {
    const r = await this.repo(id);
    const out = await this.read(r, ['remote', '-v']);
    const byName = new Map<string, GitRemote>();
    for (const line of out.split('\n')) {
      const m = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line);
      if (!m) continue;
      const rem = byName.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
      if (m[3] === 'fetch') rem.fetchUrl = m[2];
      else rem.pushUrl = m[2];
      byName.set(m[1], rem);
    }
    return [...byName.values()];
  }

  async addRemote(id: string, nameIn: string, urlIn: string): Promise<void> {
    const r = await this.repo(id);
    const name = v.remoteName(nameIn);
    const url = v.remoteUrl(urlIn);
    await this.checkRefFormat(r, [`refs/remotes/${name}/x`], 'remote name');
    await this.write(r, () => this.w(r, ['remote', 'add', name, url]));
  }

  async removeRemote(id: string, nameIn: string): Promise<void> {
    const r = await this.repo(id);
    const name = v.remoteName(nameIn);
    await this.write(r, () => this.w(r, ['remote', 'remove', name]));
  }

  async setRemoteUrl(id: string, nameIn: string, urlIn: string): Promise<void> {
    const r = await this.repo(id);
    const name = v.remoteName(nameIn);
    const url = v.remoteUrl(urlIn);
    await this.write(r, () => this.w(r, ['remote', 'set-url', name, url]));
  }

  async fetch(id: string, optsIn?: { remote?: string; all?: boolean; prune?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const o = v.obj<{ remote?: string; all?: boolean; prune?: boolean }>(optsIn);
    const args = ['fetch', '--no-recurse-submodules'];
    if (o.prune === true) args.push('--prune');
    if (o.all === true) args.push('--all');
    else if (o.remote !== undefined) args.push(v.remoteName(o.remote));
    await this.write(r, () => this.w(r, args, {}, 'network'));
  }

  async pull(id: string, optsIn?: GitPullOptions): Promise<void> {
    const r = await this.repo(id);
    const o = v.obj<GitPullOptions>(optsIn);
    // Plain pull names the merge strategy: since Git 2.27 an unset pull.rebase stops on divergent branches.
    const args = ['pull', '--no-recurse-submodules', o.rebase === true ? '--rebase' : '--no-rebase', '--no-edit'];
    if (o.allPrune === true) args.push('--all', '--prune');
    await this.write(r, () => this.w(r, args, {}, 'network'));
  }

  async push(id: string, optsIn?: GitPushOptions): Promise<void> {
    const r = await this.repo(id);
    const o = v.obj<GitPushOptions>(optsIn);
    await this.write(r, async () => {
      const branch = o.branch !== undefined ? v.name(o.branch, 'Branch') : (await this.read(r, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { okCodes: [0, 1] })).trim();
      if (!branch) throw invalid('Check out a branch before pushing.');
      const upstream = (await this.read(r, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`])).trim();
      const [upRemote, upRef] = upstream.split('\0');
      const args = ['push', '--porcelain'];
      if (o.forceWithLease === true) args.push('--force-with-lease');
      if (o.tags === true) args.push('--tags');
      if (upRemote && upRef && o.setUpstream !== true) {
        const remote = o.remote !== undefined ? v.remoteName(o.remote) : upRemote;
        args.push(remote, remote === upRemote ? `refs/heads/${branch}:${upRef}` : branch);
      } else {
        if (o.setUpstream !== true) throw new GitError('NO_UPSTREAM', `The branch ${branch} has no upstream branch.`);
        const remote = o.remote !== undefined ? v.remoteName(o.remote) : await this.defaultRemote(r);
        args.push('--set-upstream', remote, branch);
      }
      await this.w(r, args, {}, 'network');
    });
  }

  private async defaultRemote(r: Repo): Promise<string> {
    const names = (await this.read(r, ['remote'])).split('\n').filter(Boolean);
    if (names.includes('origin')) return 'origin';
    if (names.length === 1) return names[0];
    throw invalid(names.length ? 'Choose a remote to push to.' : 'Add a remote first.');
  }

  // ---- stash -----------------------------------------------------------------------------

  async stashes(id: string): Promise<GitStash[]> {
    const r = await this.repo(id);
    if (!(await this.stashCount(r))) return [];
    return parseStashes(await this.read(r, ['stash', 'list', `--format=${STASH_FORMAT}`]));
  }

  async stashPush(id: string, optsIn?: { message?: string; includeUntracked?: boolean; keepIndex?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const o = v.obj<{ message?: string; includeUntracked?: boolean; keepIndex?: boolean }>(optsIn);
    const message = v.optText(o.message, 'Message', 10_000);
    const args = ['stash', 'push'];
    if (message) args.push('-m', message.replace(/\n/g, ' '));
    if (o.includeUntracked === true) args.push('--include-untracked');
    if (o.keepIndex === true) args.push('--keep-index');
    await this.write(r, async () => {
      const res = await this.w(r, args);
      if (/No local changes to save/.test(res.stdout.toString('utf8') + res.stderr)) throw new GitError('NOTHING_TO_COMMIT', 'There are no changes to stash.');
    });
  }

  private stashRef(i: unknown): string {
    return `stash@{${v.nonNegInt(i, 'Stash index')}}`;
  }

  async stashApply(id: string, index: number): Promise<void> {
    const r = await this.repo(id);
    const s = this.stashRef(index);
    await this.write(r, () => this.w(r, ['stash', 'apply', s]));
  }

  async stashPop(id: string, index: number): Promise<void> {
    const r = await this.repo(id);
    const s = this.stashRef(index);
    await this.write(r, () => this.w(r, ['stash', 'pop', s]));
  }

  async stashDrop(id: string, index: number): Promise<void> {
    const r = await this.repo(id);
    const s = this.stashRef(index);
    await this.write(r, () => this.w(r, ['stash', 'drop', s]));
  }

  // ---- worktrees -------------------------------------------------------------------------

  private same(a: string, b: string): boolean {
    const real = (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    return real(a) === real(b);
  }

  async worktrees(id: string): Promise<GitWorktree[]> {
    const r = await this.repo(id);
    return parseWorktrees(await this.read(r, ['worktree', 'list', '--porcelain', '-z']), r.root, (a, b) => this.same(a, b));
  }

  async worktreeAdd(id: string, optsIn: { path?: string; ref?: string; newBranch?: string }): Promise<GitWorktree | null> {
    const r = await this.repo(id);
    const o = v.obj<{ path?: string; ref?: string; newBranch?: string }>(optsIn);
    const ref = v.optRef(o.ref);
    const newBranch = o.newBranch ? v.name(o.newBranch, 'Branch name') : undefined;
    if (newBranch) await this.checkRefFormat(r, ['--branch', newBranch], 'branch name');
    let target: string | null;
    if (o.path !== undefined && o.path !== null && o.path !== '') target = v.absPath(o.path);
    else target = this.deps.chooseFolder ? await this.deps.chooseFolder() : null;
    if (!target) return null;
    const dest = v.absPath(target);
    await this.write(r, () => this.w(r, ['worktree', 'add', ...(newBranch ? ['-b', newBranch] : []), dest, ...(ref ? [ref] : [])]));
    return (await this.worktrees(id)).find((t) => this.same(t.path, dest)) ?? null;
  }

  async worktreeRemove(id: string, pathIn: string, optsIn?: { force?: boolean }): Promise<void> {
    const r = await this.repo(id);
    const target = v.absPath(pathIn, 'Worktree');
    const known = (await this.worktrees(id)).find((t) => this.same(t.path, target));
    if (!known) throw invalid('That folder is not a worktree of this repository.');
    if (known.current) throw invalid('The worktree this vault is in cannot be removed from here.');
    const force = v.obj<{ force?: boolean }>(optsIn).force === true;
    await this.write(r, () => this.w(r, ['worktree', 'remove', ...(force ? ['--force'] : []), known.path]));
  }

  async worktreePrune(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, () => this.w(r, ['worktree', 'prune']));
  }

  async worktreeRepair(id: string): Promise<void> {
    const r = await this.repo(id);
    await this.write(r, () => this.w(r, ['worktree', 'repair']));
  }

  // ---- change events ---------------------------------------------------------------------

  /**
   * Calls `cb` (debounced) after changes in the repository's git dir. One watcher serves every
   * subscriber of a repository. Read commands run with GIT_OPTIONAL_LOCKS=0, so they never rewrite
   * the index and cannot trigger it themselves.
   */
  async watch(id: string, cb: () => void): Promise<() => void> {
    const r = await this.repo(id);
    let w = this.watches.get(r.gitDir);
    if (!w) {
      const subscribers = new Set<() => void>();
      let timer: NodeJS.Timeout | null = null;
      const fire = () => {
        timer = null;
        this.bump(r);
        for (const s of [...subscribers]) s();
      };
      const onEvent = (base: string) => (_t: string, name: string | Buffer | null) => {
        if (name === null) return;
        const rel = name.toString().split(path.sep).join('/');
        // The common dir of a linked worktree holds only the shared refs; its HEAD and index belong to another worktree.
        const relevant = base === r.gitDir ? watchedName(rel) : rel === 'packed-refs' || rel.startsWith('refs/') || rel === 'logs/refs/stash';
        if (!relevant || rel.endsWith('.lock')) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(fire, CHANGE_DEBOUNCE_MS);
      };
      const watchers: fs.FSWatcher[] = [];
      const dirs = r.commonDir === r.gitDir ? [r.gitDir] : [r.gitDir, r.commonDir];
      const poll = this.deps.watchMode === 'poll';
      const kick = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(fire, CHANGE_DEBOUNCE_MS);
      };
      const targets: { dir: string; recursive: boolean; listener: ReturnType<typeof onEvent> | (() => void) }[] = [];
      for (const dir of dirs) {
        if (!poll) targets.push({ dir, recursive: true, listener: onEvent(dir) });
        else targets.push({ dir, recursive: false, listener: onEvent(dir) }, { dir: path.join(dir, 'refs', 'heads'), recursive: false, listener: kick });
      }
      for (const t of targets) {
        try {
          const fw = fs.watch(t.dir, { recursive: t.recursive, persistent: false }, t.listener);
          fw.on('error', () => {});
          watchers.push(fw);
        } catch {
          // No events then; the renderer still refreshes after its own actions and on focus.
        }
      }
      // Watches miss changes that a rename over a watched name hides on some file systems; polling the
      // few files Git rewrites costs five stats per interval.
      const stamps = new Map<string, string>();
      const sample = (): boolean => {
        let changed = false;
        const polled: [string, readonly string[]][] = [[r.gitDir, POLLED]];
        if (r.commonDir !== r.gitDir) polled.push([r.commonDir, ['packed-refs']]);
        for (const [dir, names] of polled) {
          for (const n of names) {
            const f = path.join(dir, n);
            let stamp = '';
            try {
              const st = fs.statSync(f);
              stamp = `${st.mtimeMs}:${st.size}`;
            } catch {
              // Absent files have an empty stamp.
            }
            if (stamps.get(f) !== stamp) {
              if (stamps.has(f)) changed = true;
              stamps.set(f, stamp);
            }
          }
        }
        return changed;
      };
      let poller: NodeJS.Timeout | null = null;
      if (poll) {
        sample();
        poller = setInterval(() => {
          if (sample()) kick();
        }, this.deps.pollMs ?? 5000);
        poller.unref?.();
      }
      w = {
        subscribers,
        stop: () => {
          if (timer) clearTimeout(timer);
          if (poller) clearInterval(poller);
          for (const fw of watchers) fw.close();
        },
      };
      this.watches.set(r.gitDir, w);
    }
    const watch = w;
    watch.subscribers.add(cb);
    return () => {
      watch.subscribers.delete(cb);
      if (!watch.subscribers.size && this.watches.get(r.gitDir) === watch) {
        watch.stop();
        this.watches.delete(r.gitDir);
      }
    };
  }

  dispose(): void {
    for (const w of this.watches.values()) w.stop();
    this.watches.clear();
  }
}
