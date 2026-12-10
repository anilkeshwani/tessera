import type { FileStat, FsEvent, VaultFS } from '@/core/fs/VaultFS';
import { GIT_DIR_ROOT, VaultGitFs } from './fsShim';
import { mergeFile, type Side } from './merge';
import { BUILTIN_IGNORES, conflictPath, LIMITS, unsafeRemotePath } from './paths';
import { diffTrees, listTree, updateTree, type BlobRef, type GitCtx, type TreeChange } from './treeOps';
import type { ActivityRecord, CommitInfo, ConflictRecord, GitApi, GitHttpClient, SyncConfig, SyncProgress, SyncResult } from './types';
import { writeFromOutside } from '@/core/fs/writeGuard';

/** Device-local state lives inside `.git`, so it is never committed and never leaves this device. */
export const STATE_DIR = '.git/tessera-sync';
export const CONFIG_FILE = `${STATE_DIR}/config.json`;
const JOURNAL_FILE = `${STATE_DIR}/journal.json`;
const ACTIVITY_FILE = `${STATE_DIR}/activity.json`;
const ACTIVITY_KEEP = 200;
const MAX_PUSH_ATTEMPTS = 4;
const DEEPEN_STEPS = 3;
const ADD_CHUNK = 400;
const BLOB_MODES = new Set(['100644', '100755']);
/** Server replies that mean "someone pushed first": fetch, integrate and try again. */
const STALE_PUSH = /fast-forward|fetch first|incorrect old value|stale info|failed to lock|cannot lock ref/i;

export type SyncErrorKind = 'auth' | 'network' | 'not-found' | 'unsafe' | 'config' | 'rejected' | 'busy' | 'other';

/** A failure with a message fit to show the user. The message never contains credentials. */
export class SyncError extends Error {
  constructor(message: string, readonly kind: SyncErrorKind, readonly retryable = true) {
    super(message);
  }
}

interface Journal {
  phase: 'apply';
  branch: string;
  from: string | null;
  to: string;
  at: number;
}

export interface EngineOptions {
  git: GitApi;
  fs: VaultFS;
  config: SyncConfig;
  http: GitHttpClient;
  now?: () => number;
  onProgress?: (p: SyncProgress) => void;
  /** Runs before the working tree is written, for example to save editors with unsaved text. */
  beforeApply?: () => Promise<void>;
  /** Strings that must never appear in an error message (the token). */
  secrets?: string[];
}

export interface RunOptions {
  /** Stop starting new network phases after this many milliseconds (app going to the background). */
  budgetMs?: number;
  trigger?: string;
  /** Skip the network: only commit local changes. */
  localOnly?: boolean;
}

export interface RemoteInfo {
  /** The configured branch exists on the remote. */
  branchExists: boolean;
  /** The remote has no branches at all. */
  empty: boolean;
  branches: string[];
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function deviceOf(message: string, fallback: string): string {
  return /^Tessera-Device: (.+)$/m.exec(message)?.[1]?.trim() || fallback;
}

/** Turns library and transport errors into readable messages, with secrets removed. */
export function friendlyError(err: unknown, secrets: string[] = [], host = 'the server'): SyncError {
  if (err instanceof SyncError) return new SyncError(redact(err.message, secrets), err.kind, err.retryable);
  const e = err as { code?: string; message?: string; data?: { statusCode?: number; statusMessage?: string; response?: string } };
  const raw = redact(String(e?.message ?? err), secrets);
  const status = e?.data?.statusCode;
  if (e?.code === 'HttpError' && (status === 401 || status === 403)) {
    return new SyncError(`${host} refused the credentials (HTTP ${status}). Check the user name and that the token is valid and can read and write this repository.`, 'auth', false);
  }
  if (e?.code === 'HttpError' && status === 404) return new SyncError(`Repository not found at ${host} (HTTP 404). Check the address, and that the token can access this repository.`, 'not-found', false);
  if (e?.code === 'HttpError') return new SyncError(`${host} answered HTTP ${status}${e.data?.statusMessage ? ` ${e.data.statusMessage}` : ''}.`, 'network');
  if (e?.code === 'SmartHttpError') return new SyncError(`${host} did not answer like a git server. Check the repository address.`, 'config', false);
  if (e?.code === 'UnsafeFilepathError') return new SyncError(`The remote contains an unsafe path (${raw}). Sync stopped without changing any file.`, 'unsafe', false);
  if (e?.code === 'UserCanceledError') return new SyncError('Sync was canceled.', 'auth', false);
  if (/Failed to fetch|NetworkError|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timed out|offline|Load failed|network/i.test(raw)) {
    return new SyncError(`Could not reach ${host}. Check the connection; sync retries later.`, 'network');
  }
  return new SyncError(raw, 'other');
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[redacted]');
  return out;
}

/**
 * Git-based sync of one vault: commits local changes, fetches, integrates (fast-forward or a
 * per-file three-way merge that never loses text) and pushes. One run at a time per engine; the
 * working-tree update is journaled so a run killed halfway finishes on the next start.
 */
export class SyncEngine {
  readonly shim: VaultGitFs;
  private running: Promise<SyncResult> | null = null;
  private queued: Promise<SyncResult> | null = null;
  private cache: object = {};
  private configured = false;
  private deadline = Infinity;

  constructor(private o: EngineOptions) {
    this.shim = new VaultGitFs(o.fs);
  }

  get config(): SyncConfig {
    return this.o.config;
  }

  get busy(): boolean {
    return this.running !== null;
  }

  private get ctx(): GitCtx {
    return { git: this.o.git, fs: this.shim, dir: GIT_DIR_ROOT, cache: this.cache };
  }

  private get b() {
    return { fs: this.shim, dir: GIT_DIR_ROOT, cache: this.cache };
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private progress(p: SyncProgress): void {
    this.o.onProgress?.(p);
  }

  private get host(): string {
    try {
      return new URL(this.o.config.remoteUrl).host;
    } catch {
      return 'the server';
    }
  }

  private get localRef(): string {
    return `refs/heads/${this.o.config.branch}`;
  }

  private get remoteRef(): string {
    return `refs/remotes/origin/${this.o.config.branch}`;
  }

  /**
   * Runs one sync. A call while a sync runs queues exactly one follow-up run (edits made during
   * the first run are picked up) and returns its result; further calls share that follow-up.
   */
  sync(opts: RunOptions = {}): Promise<SyncResult> {
    if (!this.running) return this.start(opts);
    return (this.queued ??= this.running
      .catch(() => undefined)
      .then(() => {
        this.queued = null;
        return this.start(opts);
      }));
  }

  private start(opts: RunOptions): Promise<SyncResult> {
    const p = this.run(opts).finally(() => {
      if (this.running === p) this.running = null;
    });
    this.running = p;
    return p;
  }

  private async run(opts: RunOptions): Promise<SyncResult> {
    const t0 = this.now();
    const timings: Record<string, number> = {};
    const mark = (k: string, since: number) => (timings[k] = (timings[k] ?? 0) + this.now() - since);
    this.cache = {};
    this.deadline = opts.budgetMs ? t0 + opts.budgetMs : Infinity;
    const result: SyncResult = { changedPaths: [], committed: 0, pushed: false, conflicts: [], fastForward: false, merged: false, durationMs: 0, timings };
    try {
      this.progress({ phase: 'preparing' });
      let t = this.now();
      await this.ensureRepo();
      await this.resume(result);
      mark('prepare', t);

      t = this.now();
      result.committed += await this.commitLocal();
      mark('commit', t);
      if (opts.localOnly || this.now() > this.deadline) return this.finish(result, t0, opts);

      for (let attempt = 0; attempt < MAX_PUSH_ATTEMPTS; attempt++) {
        t = this.now();
        const remote = await this.fetch();
        mark('fetch', t);
        if (this.now() > this.deadline) break;
        t = this.now();
        const protectedEdits = await this.integrate(remote, result);
        mark('integrate', t);
        if (protectedEdits) result.committed += await this.commitLocal();
        const local = await this.resolve(this.localRef);
        if (!local || local === remote) {
          result.pushed = local !== null;
          break;
        }
        if (this.now() > this.deadline) break;
        t = this.now();
        const ok = await this.push(local);
        mark('push', t);
        if (ok) {
          result.pushed = true;
          break;
        }
        if (attempt === MAX_PUSH_ATTEMPTS - 1) throw new SyncError('The remote kept changing while this device was pushing. Try again in a moment.', 'rejected');
      }
      return this.finish(result, t0, opts);
    } catch (err) {
      const e = friendlyError(err, this.o.secrets, this.host);
      await this.record({ at: t0, device: this.o.config.deviceName, ok: false, committed: result.committed, received: result.changedPaths.length, conflicts: result.conflicts, durationMs: this.now() - t0, error: e.message, trigger: opts.trigger });
      throw e;
    } finally {
      this.cache = {};
      this.progress({ phase: 'idle' });
    }
  }

  private async finish(result: SyncResult, t0: number, opts: RunOptions): Promise<SyncResult> {
    result.durationMs = this.now() - t0;
    await this.record({ at: t0, device: this.o.config.deviceName, ok: true, committed: result.committed, received: result.changedPaths.length, conflicts: result.conflicts, durationMs: result.durationMs, trigger: opts.trigger });
    return result;
  }

  // ---- repository setup -------------------------------------------------------------------

  private async ensureRepo(): Promise<void> {
    const { git } = this.o;
    const { branch, remoteUrl } = this.o.config;
    const head = await this.o.fs.stat('.git/HEAD');
    if (!head) await git.init({ ...this.b, defaultBranch: branch });
    else {
      const text = (await this.o.fs.readText('.git/HEAD')).trim();
      if (text !== `ref: refs/heads/${branch}`) {
        throw new SyncError(`This vault's git repository is on "${text.replace(/^ref: refs\/heads\//, '')}", but sync is set to branch "${branch}". Change the branch in sync settings.`, 'config', false);
      }
    }
    if (this.configured) return;
    const want: [string, string | boolean][] = [
      ['core.filemode', false],
      ['core.symlinks', false],
      ['core.ignorecase', false],
      ['remote.origin.url', remoteUrl],
      ['remote.origin.fetch', `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
    ];
    for (const [path, value] of want) {
      const cur = await git.getConfig({ ...this.b, path });
      if (cur !== value && String(cur) !== String(value)) await git.setConfig({ ...this.b, path, value });
    }
    const exclude = `# Written by Tessera sync. Device-local; edit .gitignore in the vault instead.\n${BUILTIN_IGNORES.join('\n')}\n`;
    const existing = (await this.o.fs.stat('.git/info/exclude')) ? await this.o.fs.readText('.git/info/exclude') : '';
    if (existing !== exclude) await this.o.fs.writeText('.git/info/exclude', exclude);
    this.configured = true;
  }

  private async resolve(ref: string): Promise<string | null> {
    try {
      return await this.o.git.resolveRef({ ...this.b, ref });
    } catch {
      return null;
    }
  }

  // ---- committing local changes -----------------------------------------------------------

  /** Stages every change in the working tree and commits it. Returns the number of files committed. */
  async commitLocal(): Promise<number> {
    const { git, fs } = this.o;
    this.progress({ phase: 'committing' });
    const index = await fs.stat('.git/index');
    let rows: Awaited<ReturnType<GitApi['statusMatrix']>>;
    this.shim.beginScan(index ? index.mtime : Infinity);
    try {
      rows = await this.statusWithRecovery();
    } finally {
      this.shim.endScan();
    }
    const toAdd: string[] = [];
    const toRemove: string[] = [];
    let changed = 0;
    for (const [path, h, w, s] of rows) {
      if (h === 1 && w === 1 && s === 1) continue;
      if ((h === 1 && w !== 1) || (h === 0 && w !== 0)) changed++;
      if (w === 0) {
        if (s !== 0) toRemove.push(path);
      } else if (!(w === 2 && s === 2) && !(w === 1 && s === 1)) {
        toAdd.push(path);
      }
    }
    const skipped: string[] = [];
    for (let i = 0; i < toAdd.length; i += ADD_CHUNK) {
      const chunk: string[] = [];
      for (const p of toAdd.slice(i, i + ADD_CHUNK)) {
        const st = await fs.stat(p);
        if (st && st.size > LIMITS.maxFileBytes) skipped.push(p);
        else chunk.push(p);
      }
      if (chunk.length) await git.add({ ...this.b, filepath: chunk });
      this.progress({ phase: 'committing', loaded: Math.min(i + ADD_CHUNK, toAdd.length), total: toAdd.length });
    }
    for (const p of toRemove) await git.remove({ ...this.b, filepath: p });
    changed -= skipped.length;
    if (changed <= 0) return 0;
    const device = this.o.config.deviceName;
    const message = `${device}: ${changed} file${changed === 1 ? '' : 's'} changed\n\nTessera-Device: ${device}\n`;
    await git.commit({ ...this.b, message, author: this.author(), ref: this.localRef });
    return changed;
  }

  /** A truncated index (app killed while writing it) is rebuilt instead of blocking sync forever. */
  private async statusWithRecovery() {
    try {
      return await this.o.git.statusMatrix(this.b);
    } catch (err) {
      if (!/index|checksum|Invalid|magic/i.test(String((err as Error)?.message)) || !(await this.o.fs.stat('.git/index'))) throw err;
      await this.o.fs.remove('.git/index');
      this.cache = {};
      return await this.o.git.statusMatrix(this.b);
    }
  }

  private author() {
    return { name: this.o.config.authorName || this.o.config.deviceName, email: this.o.config.authorEmail || 'sync@tessera.invalid', timestamp: Math.floor(this.now() / 1000) };
  }

  // ---- network ----------------------------------------------------------------------------

  private async fetch(depth?: number, relative?: boolean): Promise<string | null> {
    const { git, http, config } = this.o;
    this.progress({ phase: 'fetching' });
    const first = !(await this.resolve(this.remoteRef)) && !(await this.resolve(this.localRef));
    try {
      await git.fetch({
        ...this.b,
        http,
        url: config.remoteUrl,
        remote: 'origin',
        ref: config.branch,
        remoteRef: config.branch,
        singleBranch: true,
        tags: false,
        depth: depth ?? (first && config.depth > 0 ? config.depth : undefined),
        relative,
        onProgress: (p) => this.progress({ phase: 'fetching', loaded: p.loaded, total: p.total }),
      });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      // An empty repository, or one without our branch yet: the first push creates it.
      if (e?.code === 'NotFoundError' || /Could not find|not found|no refs|empty/i.test(String(e?.message))) {
        if (e?.code === 'HttpError') throw err;
        return null;
      }
      throw err;
    }
    return this.resolve(this.remoteRef);
  }

  private async push(local: string): Promise<boolean> {
    const { git, http, config } = this.o;
    this.progress({ phase: 'pushing' });
    try {
      const r = await git.push({
        ...this.b,
        http,
        url: config.remoteUrl,
        remote: 'origin',
        ref: config.branch,
        remoteRef: config.branch,
        onProgress: (p) => this.progress({ phase: 'pushing', loaded: p.loaded, total: p.total }),
      });
      if (!r.ok) {
        const why = r.error ?? Object.values(r.refs ?? {}).map((x) => x.error).filter(Boolean).join('; ');
        if (STALE_PUSH.test(why)) return false;
        throw new SyncError(`The remote refused the update: ${why || 'no reason given'}.`, 'rejected');
      }
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e?.code === 'PushRejectedError') return false;
      if (e?.code === 'GitPushError' && STALE_PUSH.test(String(e.message))) return false;
      throw err;
    }
    await git.writeRef({ ...this.b, ref: this.remoteRef, value: local, force: true });
    return true;
  }

  /** Checks the address and credentials without changing anything. */
  async remoteInfo(): Promise<RemoteInfo> {
    const { git, http, config } = this.o;
    try {
      const info = await git.getRemoteInfo2({ http, url: config.remoteUrl, forPush: true });
      const branches = (info.refs ?? []).filter((r) => r.ref.startsWith('refs/heads/')).map((r) => r.ref.slice('refs/heads/'.length));
      return { branchExists: branches.includes(config.branch), empty: branches.length === 0, branches };
    } catch (err) {
      throw friendlyError(err, this.o.secrets, this.host);
    }
  }

  // ---- integration ------------------------------------------------------------------------

  /** Brings the local branch up to date with `remote`. Returns true when edits made during the run were protected. */
  private async integrate(remote: string | null, result: SyncResult): Promise<boolean> {
    const { git } = this.o;
    const local = await this.resolve(this.localRef);
    if (!remote || local === remote) return false;
    if (local && (await git.isDescendent({ ...this.b, oid: local, ancestor: remote, depth: -1 }).catch(() => false))) return false;
    if (!local || (await git.isDescendent({ ...this.b, oid: remote, ancestor: local, depth: -1 }).catch(() => false))) {
      result.fastForward = true;
      return this.apply(local, remote, result);
    }
    this.progress({ phase: 'merging' });
    let base = await this.mergeBase(local, remote);
    for (let i = 0; !base && i < DEEPEN_STEPS && (await this.o.fs.stat('.git/shallow')); i++) {
      await this.fetch(100, true);
      this.cache = {};
      base = await this.mergeBase(local, remote);
    }
    const merged = await this.buildMerge(base, local, remote, result);
    result.merged = true;
    return this.apply(local, merged, result);
  }

  private async mergeBase(a: string, b: string): Promise<string | null> {
    try {
      const bases = await this.o.git.findMergeBase({ ...this.b, oids: [a, b] });
      return bases[0] ?? null;
    } catch {
      return null;
    }
  }

  private async treeOf(commit: string | null): Promise<string | null> {
    if (!commit) return null;
    return (await this.o.git.readCommit({ ...this.b, oid: commit })).commit.tree;
  }

  private async blob(ref: BlobRef | null): Promise<Side> {
    if (!ref) return null;
    const { blob } = await this.o.git.readBlob({ ...this.b, oid: ref.oid });
    if (blob.length > LIMITS.maxFileBytes) throw new SyncError(`A file in the remote is larger than ${LIMITS.maxFileBytes / 1024 / 1024} MB. Remove it from the repository or keep it out of the vault.`, 'unsafe', false);
    return blob;
  }

  private checkRemoteChanges(changes: TreeChange[]): void {
    for (const c of changes) {
      const why = unsafeRemotePath(c.path);
      if (why) throw new SyncError(`The remote contains an unsafe path (${why}): ${JSON.stringify(c.path.slice(0, 200))}. Sync stopped without changing any file.`, 'unsafe', false);
      if (c.after && !BLOB_MODES.has(c.after.mode)) {
        const what = c.after.mode === '120000' ? 'a symbolic link' : c.after.mode === '160000' ? 'a submodule' : `an entry of mode ${c.after.mode}`;
        throw new SyncError(`The remote contains ${what} at "${c.path}", which Tessera cannot sync. Remove it from the repository.`, 'unsafe', false);
      }
    }
  }

  /**
   * Builds the merge commit in the object store only. Paths changed on one side take that side;
   * paths changed on both are merged per file; an exact rename on one side carries the other
   * side's edit along. Conflict copies become part of the merged tree.
   */
  private async buildMerge(base: string | null, local: string, remote: string, result: SyncResult): Promise<string> {
    const { git } = this.o;
    const [tb, tl, tr] = await Promise.all([this.treeOf(base), this.treeOf(local), this.treeOf(remote)]);
    const ours = new Map((await diffTrees(this.ctx, tb, tl, LIMITS.maxChangedFiles)).map((c) => [c.path, c]));
    const theirsList = await diffTrees(this.ctx, tb, tr, LIMITS.maxChangedFiles);
    this.checkRemoteChanges(theirsList);
    const theirs = new Map(theirsList.map((c) => [c.path, c]));
    const remoteCommit = await git.readCommit({ ...this.b, oid: remote });
    const from = deviceOf(remoteCommit.commit.message, remoteCommit.commit.author.name || 'another device');
    const changes = new Map<string, BlobRef | null>();
    const handled = new Set<string>();

    const oursAddedByOid = new Map<string, string>();
    for (const c of ours.values()) if (!c.before && c.after && !theirs.has(c.path)) oursAddedByOid.set(c.after.oid, c.path);
    const theirsAddedByOid = new Map<string, string>();
    for (const c of theirs.values()) if (!c.before && c.after && !ours.has(c.path)) theirsAddedByOid.set(c.after.oid, c.path);

    for (const t of theirs.values()) {
      const o = ours.get(t.path);
      // Renamed here without edits, edited there: move their edit to the new name.
      if (o && !o.after && o.before && t.after) {
        const renamed = oursAddedByOid.get(o.before.oid);
        if (renamed) {
          changes.set(renamed, t.after);
          handled.add(t.path).add(renamed);
          continue;
        }
      }
      // Edited here, renamed there without edits: keep our edit under their new name.
      if (o && o.after && t.before && !t.after) {
        const renamed = theirsAddedByOid.get(t.before.oid);
        if (renamed) {
          changes.set(renamed, o.after);
          changes.set(t.path, null);
          handled.add(t.path).add(renamed);
          continue;
        }
      }
    }

    let taken: Set<string> | null = null;
    const when = new Date(this.now());
    let n = 0;
    for (const t of theirs.values()) {
      if (handled.has(t.path)) continue;
      this.progress({ phase: 'merging', loaded: ++n, total: theirs.size });
      const o = ours.get(t.path);
      if (!o) {
        changes.set(t.path, t.after);
        continue;
      }
      if (o.after?.oid === t.after?.oid) continue;
      const m = mergeFile(t.path, await this.blob(t.before ?? o.before), await this.blob(o.after), await this.blob(t.after));
      if (m.kind === 'take') {
        if (m.how === 'ours') continue;
        if (m.how === 'theirs') changes.set(t.path, t.after);
        else changes.set(t.path, { oid: await git.writeBlob({ ...this.b, blob: m.data! }), mode: o.after?.mode ?? t.after?.mode ?? '100644' });
        continue;
      }
      // Listing both trees costs a read of every folder, so it waits for the first conflict.
      taken ??= new Set<string>([...(await listTree(this.ctx, tl)).keys(), ...(await listTree(this.ctx, tr)).keys()]);
      const names = taken;
      const copy = conflictPath(t.path, from, when, (p) => names.has(p) || changes.has(p));
      names.add(copy);
      changes.set(copy, t.after);
      result.conflicts.push({ path: t.path, copy, from });
    }

    const tree = await updateTree(this.ctx, tl, changes);
    const device = this.o.config.deviceName;
    const message = `${device}: merge changes from ${from}\n\nTessera-Device: ${device}\n`;
    return git.commit({ ...this.b, message, author: this.author(), parent: [local, remote], tree, noUpdateBranch: true, ref: this.localRef });
  }

  /**
   * Moves the working tree, index and branch from commit `from` to commit `to`. A file whose
   * content is neither the old nor the new version was edited during the run (or before an
   * interrupted run resumed); it is merged with the incoming version or kept with a conflict copy.
   * Returns true when such edits were found, so the caller commits them.
   */
  private async apply(from: string | null, to: string, result: SyncResult): Promise<boolean> {
    const { git, fs } = this.o;
    const changes = await diffTrees(this.ctx, await this.treeOf(from), await this.treeOf(to), LIMITS.maxChangedFiles);
    this.checkRemoteChanges(changes);
    await this.checkCaseCollisions(changes);
    await this.o.beforeApply?.();
    const journal: Journal = { phase: 'apply', branch: this.o.config.branch, from, to, at: this.now() };
    await fs.writeText(JOURNAL_FILE, JSON.stringify(journal));

    this.progress({ phase: 'applying', loaded: 0, total: changes.length });
    const events: FsEvent[] = [];
    const touched = new Set<string>();
    const deletedDirs = new Set<string>();
    let protectedEdits = false;
    const toCommit = await git.readCommit({ ...this.b, oid: to });
    const from_ = deviceOf(toCommit.commit.message, toCommit.commit.author.name || 'another device');
    const when = new Date(this.now());
    let i = 0;
    for (const c of changes) {
      this.progress({ phase: 'applying', loaded: ++i, total: changes.length });
      const st = await fs.stat(c.path);
      if (st?.type === 'folder') throw new SyncError(`"${c.path}" is a folder on this device but a file in the remote. Rename one of them.`, 'unsafe', false);
      const disk = st ? await fs.readBinary(c.path) : null;
      const diskOid = disk ? (await git.hashBlob({ object: disk })).oid : null;
      const afterOid = c.after?.oid ?? null;
      const beforeOid = c.before?.oid ?? null;
      if (diskOid === afterOid) {
        touched.add(c.path);
        continue;
      }
      if (diskOid === beforeOid) {
        if (c.after) await this.writeFile(c.path, (await this.blob(c.after))!, !!st, events);
        else {
          await fs.remove(c.path);
          events.push({ type: 'delete', path: c.path });
          deletedDirs.add(c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : '');
        }
        touched.add(c.path);
        result.changedPaths.push(c.path);
        continue;
      }
      // The file changed on disk after this run committed it.
      protectedEdits = true;
      touched.add(c.path);
      if (!c.after) continue;
      const m = mergeFile(c.path, await this.blob(c.before), disk, await this.blob(c.after));
      if (m.kind === 'take') {
        if (m.how !== 'ours' && m.data) {
          await this.writeFile(c.path, m.data, true, events);
          result.changedPaths.push(c.path);
        }
        continue;
      }
      const copy = conflictPath(c.path, from_, when, (p) => touched.has(p) || changes.some((x) => x.path === p));
      await this.writeFile(copy, m.copy, false, events);
      result.changedPaths.push(copy);
      result.conflicts.push({ path: c.path, copy, from: from_ });
    }
    await this.removeEmptyFolders(deletedDirs, events);

    // Index: match the files as they now are on disk; edits found above show up as staged changes.
    const present: string[] = [];
    for (const p of touched) {
      if (await fs.stat(p)) present.push(p);
      else await git.remove({ ...this.b, filepath: p }).catch(() => {});
    }
    for (const c of changes) if (c.after) this.shim.knownObjects.add(c.after.oid);
    try {
      for (let k = 0; k < present.length; k += ADD_CHUNK) await git.add({ ...this.b, filepath: present.slice(k, k + ADD_CHUNK) });
    } finally {
      this.shim.knownObjects.clear();
    }
    await git.writeRef({ ...this.b, ref: this.localRef, value: to, force: true });
    await fs.remove(JOURNAL_FILE);
    this.emitEvents(events);
    return protectedEdits;
  }

  private async writeFile(path: string, data: Uint8Array, existed: boolean, events: FsEvent[]): Promise<void> {
    // Another device's file: a write guard flags it where it would refuse a local write.
    const stat: FileStat = await writeFromOutside(this.o.fs, path, () => this.o.fs.writeBinary(path, data));
    events.push({ type: existed ? 'modify' : 'create', path, stat });
  }

  private async removeEmptyFolders(dirs: Set<string>, events: FsEvent[]): Promise<void> {
    const sorted = [...dirs].filter(Boolean).sort((a, b) => b.length - a.length);
    const seen = new Set<string>();
    for (let dir of sorted) {
      while (dir && !seen.has(dir)) {
        seen.add(dir);
        const st = await this.o.fs.stat(dir);
        if (!st || st.type !== 'folder' || (await this.o.fs.list(dir)).length) break;
        await this.o.fs.remove(dir);
        events.push({ type: 'delete', path: dir });
        dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
      }
    }
  }

  /** Case-insensitive volumes (macOS, iOS, Android shared storage) cannot hold "Note.md" and "note.md" together. */
  private async checkCaseCollisions(changes: TreeChange[]): Promise<void> {
    const added = changes.filter((c) => !c.before && c.after);
    if (!added.length) return;
    const removed = new Set(changes.filter((c) => c.before && !c.after).map((c) => c.path));
    const byLower = new Map<string, string>();
    for (const e of await this.o.fs.listAll()) if (!removed.has(e.path)) byLower.set(e.path.toLowerCase(), e.path);
    for (const c of added) {
      const other = byLower.get(c.path.toLowerCase());
      if (other && other !== c.path) {
        throw new SyncError(`The remote has "${c.path}" and this device has "${other}". These names differ only in letter case, which this device cannot store side by side. Rename one of them.`, 'unsafe', false);
      }
      byLower.set(c.path.toLowerCase(), c.path);
    }
  }

  private emitEvents(events: FsEvent[]): void {
    if (events.length) this.onChanges?.(events);
  }

  /** Receives the files a sync wrote or deleted, for `Vault.applyExternalChanges`. */
  onChanges?: (events: FsEvent[]) => void;

  /** Finishes a working-tree update that an earlier run started but did not complete. */
  private async resume(result: SyncResult): Promise<void> {
    const { fs } = this.o;
    if (!(await fs.stat(JOURNAL_FILE))) return;
    let j: Journal | null = null;
    try {
      j = JSON.parse(await fs.readText(JOURNAL_FILE)) as Journal;
    } catch {
      j = null;
    }
    const head = await this.resolve(this.localRef);
    if (!j || j.phase !== 'apply' || j.branch !== this.o.config.branch || (head !== j.from && head !== j.to)) {
      await fs.remove(JOURNAL_FILE);
      return;
    }
    // The branch may already point at `to` if only the index or journal cleanup was cut short.
    if (head === j.to && j.from) await this.o.git.writeRef({ ...this.b, ref: this.localRef, value: j.from, force: true });
    const protectedEdits = await this.apply(j.from, j.to, result);
    if (protectedEdits) result.committed += await this.commitLocal();
  }

  // ---- status, history and activity -------------------------------------------------------

  /** Commits on each side that the other lacks, counted up to `cap`. */
  async aheadBehind(cap = 500): Promise<{ ahead: number; behind: number }> {
    const local = await this.resolve(this.localRef);
    const remote = await this.resolve(this.remoteRef);
    if (!local && !remote) return { ahead: 0, behind: 0 };
    const reach = async (start: string | null) => {
      const seen = new Set<string>();
      const queue = start ? [start] : [];
      while (queue.length && seen.size < cap * 4) {
        const oid = queue.shift()!;
        if (seen.has(oid)) continue;
        seen.add(oid);
        try {
          queue.push(...(await this.o.git.readCommit({ ...this.b, oid })).commit.parent);
        } catch {
          // Shallow history ends here.
        }
      }
      return seen;
    };
    const [a, b] = await Promise.all([reach(local), reach(remote)]);
    const count = (x: Set<string>, y: Set<string>) => Math.min(cap, [...x].filter((o) => !y.has(o)).length);
    return { ahead: count(a, b), behind: count(b, a) };
  }

  /** Versions of one file, newest first: each commit where its content changed. */
  async fileHistory(path: string, limit = 50): Promise<{ oid: string; time: number; device: string; message: string }[]> {
    if (!(await this.resolve(this.localRef))) return [];
    let commits: CommitInfo[];
    try {
      commits = await this.o.git.log({ ...this.b, ref: this.localRef, filepath: path, depth: limit, force: true });
    } catch {
      return [];
    }
    return commits.map((c) => ({
      oid: c.oid,
      time: c.commit.author.timestamp * 1000,
      device: deviceOf(c.commit.message, c.commit.author.name),
      message: c.commit.message.split('\n')[0],
    }));
  }

  /** Content of `path` at `commit`, or null when it did not exist there. */
  async readAt(commit: string, path: string): Promise<Uint8Array | null> {
    try {
      return (await this.o.git.readBlob({ ...this.b, oid: commit, filepath: path })).blob;
    } catch {
      return null;
    }
  }

  async readTextAt(commit: string, path: string): Promise<string | null> {
    const b = await this.readAt(commit, path);
    return b ? dec.decode(b) : null;
  }

  /** Recent commits on the local branch (all devices), newest first. */
  async recentCommits(limit = 50): Promise<{ oid: string; time: number; device: string; message: string; merge: boolean }[]> {
    if (!(await this.resolve(this.localRef))) return [];
    const commits = await this.o.git.log({ ...this.b, ref: this.localRef, depth: limit });
    return commits.map((c) => ({
      oid: c.oid,
      time: c.commit.author.timestamp * 1000,
      device: deviceOf(c.commit.message, c.commit.author.name),
      message: c.commit.message.split('\n')[0],
      merge: c.commit.parent.length > 1,
    }));
  }

  async activity(): Promise<ActivityRecord[]> {
    try {
      if (!(await this.o.fs.stat(ACTIVITY_FILE))) return [];
      const list = JSON.parse(await this.o.fs.readText(ACTIVITY_FILE)) as ActivityRecord[];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  private async record(r: ActivityRecord): Promise<void> {
    try {
      if (!(await this.o.fs.stat('.git'))) return;
      const list = await this.activity();
      list.unshift(r);
      await this.o.fs.writeText(ACTIVITY_FILE, JSON.stringify(list.slice(0, ACTIVITY_KEEP)));
    } catch {
      // The activity log is a convenience; a failed write must not mask the sync result.
    }
  }
}

/** Reads the per-device sync settings, or null when this vault is not set up for sync. */
export async function readSyncConfig(fs: VaultFS): Promise<SyncConfig | null> {
  try {
    if (!(await fs.stat(CONFIG_FILE))) return null;
    return JSON.parse(await fs.readText(CONFIG_FILE)) as SyncConfig;
  } catch {
    return null;
  }
}

export async function writeSyncConfig(fs: VaultFS, config: SyncConfig): Promise<void> {
  await fs.writeText(CONFIG_FILE, JSON.stringify(config, null, 2));
}

export function utf8(s: string): Uint8Array {
  return enc.encode(s);
}
