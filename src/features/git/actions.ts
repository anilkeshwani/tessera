import type { App } from '@/core/app';
import type { GitFileChange } from '@/platform/gitNative';
import { gitError } from './api';
import { datedMessage, groupChanges } from './commitState';
import type { GitStoreImpl } from './store';
import { remoteExpect } from '@/core/remote/writeExpect';

/** The commit message draft, kept per vault on this device so it survives reloads without touching the vault. */
const draftKey = (store: GitStoreImpl) => `tessera:git-draft:${store.vaultId}`;
const SMART_COMMIT_KEY = 'tessera:git-smart-commit';

export function readDraft(store: GitStoreImpl): string {
  try {
    return localStorage.getItem(draftKey(store)) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(store: GitStoreImpl, text: string): void {
  try {
    if (text) localStorage.setItem(draftKey(store), text);
    else localStorage.removeItem(draftKey(store));
  } catch {
    // Storage full or blocked: the draft lives only in the input.
  }
  draftListeners.forEach((fn) => fn(store, text));
}

const draftListeners = new Set<(store: GitStoreImpl, text: string) => void>();
/** Lets the pane follow a draft changed by a command (cleared after a commit, filled by undo). */
export function onDraftChange(fn: (store: GitStoreImpl, text: string) => void): () => void {
  draftListeners.add(fn);
  return () => draftListeners.delete(fn);
}

export const hasChanges = (store: GitStoreImpl) => !!store.status()?.files.length;

/** Asks for a message when the draft is empty. Null on cancel. */
async function messageFor(app: App, store: GitStoreImpl, given?: string): Promise<string | null> {
  const m = (given ?? readDraft(store)).trim();
  if (m) return m;
  const v = await app.ui.prompt({ title: 'Commit message', placeholder: 'Describe the change', confirmLabel: 'Commit' });
  return v?.trim() ? v.trim() : null;
}

export interface CommitOptions {
  message?: string;
  amend?: boolean;
  /** Stage everything first. Without it, a commit with nothing staged offers to commit all (smart commit). */
  all?: boolean;
  then?: 'push' | 'sync';
}

/** Commits staged changes (or all, after the one-time smart commit confirmation), then pushes or syncs if asked. */
export async function commit(app: App, store: GitStoreImpl, opts: CommitOptions = {}): Promise<boolean> {
  const s = store.status();
  if (!s && !store.repo()?.root) {
    store.report(new Error(JSON.stringify({ code: 'NO_REPO', message: '', detail: '' })));
    return false;
  }
  const g = groupChanges(s?.files ?? []);
  if (g.merge.length) {
    app.ui.notice('Resolve and stage the files under "Merge changes" first', { kind: 'error' });
    return false;
  }
  let all = !!opts.all;
  if (!all && !opts.amend && g.staged.length === 0) {
    if (g.changes.length === 0) {
      app.ui.notice('There are no changes to commit');
      return false;
    }
    if (!(await confirmSmartCommit(app))) return false;
    all = true;
  }
  let message = '';
  // Amending with an empty box keeps the last commit's message.
  if (!opts.amend || (opts.message ?? readDraft(store)).trim()) {
    const m = await messageFor(app, store, opts.message);
    if (m === null) return false;
    message = m;
  }
  const done = await store.run(opts.amend ? 'Amending...' : 'Committing...', (git, id) => git.commit(id, { message, amend: opts.amend, all, noEdit: opts.amend && !message }));
  if (!done) return false;
  if (opts.message === undefined) writeDraft(store, '');
  if (opts.then === 'push') await push(app, store);
  else if (opts.then === 'sync') await sync(app, store);
  return true;
}

async function confirmSmartCommit(app: App): Promise<boolean> {
  try {
    if (localStorage.getItem(SMART_COMMIT_KEY) === 'always') return true;
  } catch {
    // Ask every time.
  }
  const ok = await app.ui.confirm({
    title: 'Commit all changes?',
    message: 'There are no staged changes. Stage all changes and commit them directly? Tessera will not ask again.',
    confirmLabel: 'Commit all',
  });
  if (ok) {
    try {
      localStorage.setItem(SMART_COMMIT_KEY, 'always');
    } catch {
      // Ask again next time.
    }
  }
  return ok;
}

/** The remote a new branch is published to: origin when it exists, else the only remote. */
async function publishRemote(app: App, store: GitStoreImpl): Promise<string | null> {
  const git = store.native;
  if (!git) return null;
  let remotes: { name: string }[] = [];
  try {
    remotes = await git.remotes(store.vaultId);
  } catch (e) {
    store.report(e, 'Publishing...');
    return null;
  }
  if (!remotes.length) {
    app.ui.notice('This repository has no remote. Add one with "Git: add remote", then publish.', { kind: 'error', timeout: 8000 });
    return null;
  }
  return remotes.find((r) => r.name === 'origin')?.name ?? remotes[0].name;
}

export async function publish(app: App, store: GitStoreImpl): Promise<boolean> {
  const branch = store.status()?.branch;
  if (!branch) {
    app.ui.notice('Check out a branch before publishing', { kind: 'error' });
    return false;
  }
  const remote = await publishRemote(app, store);
  if (!remote) return false;
  return (await store.run('Publishing...', (git, id) => git.push(id, { remote, branch, setUpstream: true }).then(() => true))) === true;
}

export async function push(app: App, store: GitStoreImpl, opts: { forceWithLease?: boolean } = {}): Promise<boolean> {
  const s = store.status();
  if (s && s.branch && !s.upstream) return publish(app, store);
  if (opts.forceWithLease) {
    const ok = await app.ui.confirm({
      title: 'Force push?',
      message: `This overwrites ${s?.upstream ?? 'the remote branch'} with your local history. It fails if the remote has commits you have not fetched.`,
      confirmLabel: 'Force push',
      danger: true,
    });
    if (!ok) return false;
  }
  return (await store.run(opts.forceWithLease ? 'Force pushing...' : 'Pushing...', (git, id) => git.push(id, { forceWithLease: opts.forceWithLease }).then(() => true))) === true;
}

export async function pull(store: GitStoreImpl, opts: { rebase?: boolean; allPrune?: boolean } = {}): Promise<boolean> {
  return (await store.run('Pulling...', (git, id) => git.pull(id, opts).then(() => true))) === true;
}

export async function fetch(store: GitStoreImpl, opts: { all?: boolean; prune?: boolean } = {}): Promise<boolean> {
  return (await store.run('Fetching...', (git, id) => git.fetch(id, opts).then(() => true))) === true;
}

/** Pull, then push, as VS Code's Sync. A branch without upstream is published instead. */
export async function sync(app: App, store: GitStoreImpl): Promise<boolean> {
  const s = store.status();
  if (s && s.branch && !s.upstream) return publish(app, store);
  if (!(await pull(store))) return false;
  return push(app, store);
}

/** The `jc` alias: `git add -A`, then a commit whose subject is the date and whose body is the sorted status. */
export async function commitAllDated(app: App, store: GitStoreImpl): Promise<boolean> {
  const done = await store.run('Committing...', async (git, id) => {
    await git.stageAll(id);
    const s = await git.status(id);
    if (!s.files.length) return 'empty' as const;
    await git.commit(id, { message: datedMessage(s.files) });
    return 'done' as const;
  });
  if (done === 'empty') app.ui.notice('There are no changes to commit');
  return done === 'done';
}

/** The `jp` alias: pull, the dated commit of everything, then push. */
export async function pullCommitAllPush(app: App, store: GitStoreImpl): Promise<boolean> {
  if (store.status()?.upstream && !(await pull(store))) return false;
  if (!(await commitAllDated(app, store))) return false;
  return push(app, store);
}

export async function undoLastCommit(app: App, store: GitStoreImpl): Promise<void> {
  if (!store.status()?.head) {
    app.ui.notice('There is no commit to undo');
    return;
  }
  const r = await store.run('Undoing commit...', (git, id) => git.undoLastCommit(id));
  if (r) {
    // As in VS Code, the undone message returns to the box so the commit can be redone.
    if (!readDraft(store).trim()) writeDraft(store, r.message);
    app.ui.notice('Undid the last commit; its changes are staged');
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Discards working tree changes after a confirmation that names what is lost. Untracked files go to the trash. */
export async function discard(app: App, store: GitStoreImpl, files: GitFileChange[]): Promise<boolean> {
  if (!files.length) return false;
  const untracked = files.filter((f) => f.untracked).length;
  const tracked = files.length - untracked;
  const name = files.length === 1 ? `"${files[0].path.slice(files[0].path.lastIndexOf('/') + 1)}"` : plural(files.length, 'file');
  const parts: string[] = [];
  if (tracked) parts.push(`changes to ${tracked === files.length ? name : plural(tracked, 'tracked file')} are lost`);
  if (untracked) parts.push(`${untracked === files.length ? name : plural(untracked, 'untracked file')} ${untracked === 1 ? 'moves' : 'move'} to the trash`);
  const ok = await app.ui.confirm({
    title: files.length === 1 ? `Discard changes in ${name}?` : `Discard changes in ${name}?`,
    message: `This cannot be undone: ${parts.join(' and ')}.`,
    confirmLabel: 'Discard',
    danger: true,
  });
  if (!ok) return false;
  return (await store.run('Discarding...', (git, id) => git.discard(id, files.map((f) => f.path)).then(() => true))) === true;
}

export async function discardAll(app: App, store: GitStoreImpl): Promise<boolean> {
  const g = groupChanges(store.status()?.files ?? []);
  if (!g.changes.length) {
    app.ui.notice('There are no changes to discard');
    return false;
  }
  return discard(app, store, g.changes);
}

export async function initRepository(app: App, store: GitStoreImpl): Promise<boolean> {
  const r = await store.run('Initializing...', (git, id) => git.init(id));
  if (!r) return false;
  await store.reloadRepo();
  app.ui.notice('Initialized an empty Git repository');
  return true;
}

export async function stagePaths(store: GitStoreImpl, paths: string[]): Promise<void> {
  if (paths.length) await store.run('Staging...', (git, id) => git.stage(id, paths));
}

export async function unstagePaths(store: GitStoreImpl, paths: string[]): Promise<void> {
  if (paths.length) await store.run('Unstaging...', (git, id) => git.unstage(id, paths));
}

/** Appends a path to the repository's root .gitignore through the vault when it is inside it. */
export async function addToGitignore(app: App, store: GitStoreImpl, repoPath: string): Promise<void> {
  const prefix = store.repo()?.prefix ?? '';
  if (prefix) {
    // The root .gitignore is outside the vault; a vault-level one ignores the path just as well.
    const rel = store.toVaultPath(repoPath);
    if (rel === null) {
      app.ui.notice('Files outside the vault folder cannot be added to .gitignore from here', { kind: 'error' });
      return;
    }
    return appendIgnore(app, store, '.gitignore', `/${rel}`);
  }
  return appendIgnore(app, store, '.gitignore', `/${repoPath}`);
}

async function appendIgnore(app: App, store: GitStoreImpl, file: string, line: string): Promise<void> {
  try {
    const exists = await app.fs.stat(file);
    const text = exists ? await app.fs.readText(file) : '';
    if (text.split('\n').some((l) => l.trim() === line)) return;
    // On a remote vault the server refuses the write if the file changed since this read.
    await app.fs.writeText(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`, await remoteExpect(app.fs, exists ? text : null));
    await store.refresh();
  } catch (e) {
    app.ui.notice(`Could not update .gitignore: ${gitError(e).message}`, { kind: 'error' });
  }
}
