import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { MIN_GIT_VERSION, type GitErrorInfo, type GitRepoInfo, type GitStatus, type NativeGit } from '@/platform/gitNative';
import { gitError, type GitStore } from './api';

/** How long vault file events settle before status is read again. */
export const VAULT_EVENT_DEBOUNCE_MS = 400;

export interface GitErrorText {
  /** One line for the notice. */
  message: string;
  /** What to do next, when there is something to say. */
  hint?: string;
  /** An action the UI may offer: publish the branch or pull first. */
  offer?: 'publish' | 'pull';
}

const ON_LINUX = typeof navigator !== 'undefined' && /Linux/.test(navigator.userAgent);

/**
 * Why Git is unavailable, for the computer that runs it: this Mac, or the server of a remote vault.
 * `found` is the version of a Git that is too old; without it no Git was found.
 */
export function noGitText(where: { remote: boolean; found?: string | null; mac?: boolean }): GitErrorText {
  const { remote, found } = where;
  const install = where.mac === false ? 'Install Git with your package manager' : 'Install the Xcode command line tools (xcode-select --install) or Homebrew git';
  if (found && remote) return { message: 'Git on the server is too old', hint: `Tessera found Git ${found} on the server and needs Git ${MIN_GIT_VERSION} or newer. Update Git there, then reopen the vault.` };
  if (found) return { message: 'Git is too old', hint: `Tessera found Git ${found} and needs Git ${MIN_GIT_VERSION} or newer. ${install}, then reopen the vault.` };
  if (remote) return { message: 'Git is not installed on the server', hint: `Install Git ${MIN_GIT_VERSION} or newer on the server, then reopen the vault.` };
  return { message: 'Git is not installed', hint: `${install}, then reopen the vault.` };
}

/** Turns a native error into text that says what happened and what to do next. `remote` is true for a remote vault. */
export function describeGitError(info: GitErrorInfo, label?: string, remote = false): GitErrorText {
  const what = label ? label.replace(/\.\.\.$/, '').toLowerCase() : 'the git command';
  switch (info.code) {
    case 'NO_GIT':
      // GitService names the version of a Git that is too old in its message.
      return noGitText({ remote, mac: !ON_LINUX, found: /\bGit (\S+) is too old\b/.exec(info.message ?? '')?.[1] ?? null });
    case 'NO_REPO':
      return { message: 'This vault is not in a Git repository', hint: 'Open Source control and choose "Initialize repository".' };
    case 'AUTH':
      return { message: 'The remote refused the credentials', hint: 'Tessera runs your system git, so it uses the same credential helper and SSH agent as the terminal. Check that `git fetch` works there.' };
    case 'NO_UPSTREAM':
      return { message: 'This branch has no upstream branch', hint: 'Publish the branch to push it and set its upstream.', offer: 'publish' };
    case 'NON_FAST_FORWARD':
      return { message: 'The remote has commits you do not have', hint: 'Pull first, then push again.', offer: 'pull' };
    case 'NO_IDENTITY':
      return { message: 'Git does not know who you are', hint: 'Set your name and email in a terminal: git config --global user.name "Your Name" and git config --global user.email "you@example.com".' };
    case 'NOTHING_TO_COMMIT':
      return { message: 'There are no changes to commit' };
    case 'CONFLICT':
      return { message: 'The operation stopped on conflicts', hint: 'Resolve the files under "Merge changes", stage them and choose Continue, or Abort.' };
    case 'LOCKED':
      return { message: 'Another git process is running in this repository', hint: 'Wait for it to finish. If none is running, remove .git/index.lock.' };
    case 'DIRTY_TREE':
      return { message: 'Local changes would be overwritten', hint: 'Commit or stash your changes first.' };
    case 'PATCH_FAILED':
      return { message: 'The change no longer applies', hint: 'The file changed since the diff was read. The diff has been reloaded; try again.' };
    case 'TIMEOUT':
      return { message: `Git took too long to ${what}`, hint: 'Check the network connection and try again.' };
    default:
      return { message: info.message || `Could not ${what}` };
  }
}

/** The vault id the Electron file system serves (local or remote). The id is not on `App`, so it comes from the fs adapter. */
function nativeVaultId(app: App): string {
  const fs = app.fs as unknown as { kind?: string; vault?: { id?: string } };
  return fs.kind === 'electron' || fs.kind === 'remote' ? fs.vault?.id ?? '' : '';
}

/**
 * Hook for features that write to the repository on their own (the Sync feature). While a reason is
 * set, `run` refuses Git write actions and the pane says why. Sync signals its runs through the `tessera:sync-busy` window event.
 */
export function setGitLock(app: App, reason: string | null): void {
  locks.get(app)?.(reason);
}
const locks = new WeakMap<App, (reason: string | null) => void>();

export class GitStoreImpl implements GitStore {
  readonly native: NativeGit | null;
  readonly vaultId: string;
  readonly repo: Accessor<GitRepoInfo | null>;
  readonly status: Accessor<GitStatus | null>;
  readonly busy: Accessor<string | null>;
  /** Why Git write actions are refused right now, or null. */
  readonly locked: Accessor<string | null>;
  /** The last failure of a status read, shown by the pane. */
  readonly readError: Accessor<GitErrorInfo | null>;
  /** True once the first repository read finished. */
  readonly loaded: Accessor<boolean>;
  /** Counts status reads, for tests and the idle-loop check. */
  reads = 0;

  private setRepo: (v: GitRepoInfo | null) => void;
  private setStatus: (v: GitStatus | null) => void;
  private setBusy: (v: string | null) => void;
  private setReadError: (v: GitErrorInfo | null) => void;
  private setLoaded: (v: boolean) => void;
  private inflight: Promise<void> | null = null;
  private queued = false;
  private running = 0;
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  /** Offers an action after an error; set by the feature, which knows how to publish and pull. */
  onOffer: ((offer: 'publish' | 'pull') => void) | null = null;

  constructor(
    private app: App,
    native: NativeGit | null,
    vaultId: string,
    private flush: () => Promise<void> = () => flushNoteSaves(app),
  ) {
    this.native = native;
    this.vaultId = vaultId;
    [this.repo, this.setRepo] = createSignal<GitRepoInfo | null>(null);
    [this.status, this.setStatus] = createSignal<GitStatus | null>(null, { equals: false });
    [this.busy, this.setBusy] = createSignal<string | null>(null);
    const [locked, setLocked] = createSignal<string | null>(null);
    this.locked = locked;
    locks.set(app, setLocked);
    if (typeof window !== 'undefined') window.addEventListener('tessera:sync-busy', (e) => setLocked((e as CustomEvent<boolean>).detail ? 'Sync is running. Git actions resume when it finishes.' : null));
    [this.readError, this.setReadError] = createSignal<GitErrorInfo | null>(null);
    [this.loaded, this.setLoaded] = createSignal(false);
  }

  /** Subscribes to repository changes, window focus and vault file events, and reads the first status. */
  start(): void {
    const git = this.native;
    if (!git) return;
    this.offs.push(git.onChange((id) => id === this.vaultId && void this.refresh()));
    const onFocus = () => void this.refresh();
    window.addEventListener('focus', onFocus);
    this.offs.push(() => window.removeEventListener('focus', onFocus));
    const soon = () => this.refreshSoon();
    this.offs.push(this.app.vault.on('create', soon), this.app.vault.on('modify', soon), this.app.vault.on('delete', soon), this.app.vault.on('rename', soon));
    void this.refresh();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.offs.forEach((off) => off());
    this.offs = [];
    locks.delete(this.app);
  }

  /** Debounced refresh for bursts of file events. */
  refreshSoon(ms = VAULT_EVENT_DEBOUNCE_MS): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), ms);
  }

  refresh(): Promise<void> {
    if (this.inflight) {
      this.queued = true;
      return this.inflight;
    }
    const p = (async () => {
      do {
        this.queued = false;
        await this.readOnce();
      } while (this.queued && !this.disposed);
    })().finally(() => {
      if (this.inflight === p) this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  /** Re-reads the repository location, for after `init` or a repository created outside the app. */
  async reloadRepo(): Promise<void> {
    this.setRepo(null);
    await this.refresh();
  }

  private async readOnce(): Promise<void> {
    const git = this.native;
    if (!git || this.disposed) return;
    try {
      let repo = this.repo();
      if (!repo?.root) {
        repo = await git.repoInfo(this.vaultId);
        this.setRepo(repo);
      }
      if (!repo.gitAvailable || !repo.root) {
        this.setStatus(null);
        this.setReadError(null);
        return;
      }
      this.reads++;
      const s = await git.status(this.vaultId);
      if (this.disposed) return;
      this.setStatus(s);
      this.setReadError(null);
    } catch (e) {
      const info = gitError(e);
      // The repository may have been deleted or the binary removed: look again next time.
      if (info.code === 'NO_REPO' || info.code === 'NO_GIT') {
        this.setRepo(null);
        this.setStatus(null);
      }
      this.setReadError(info);
    } finally {
      this.setLoaded(true);
    }
  }

  async run<T>(label: string, fn: (git: NativeGit, vaultId: string) => Promise<T>): Promise<T | undefined> {
    const git = this.native;
    if (!git) return undefined;
    const lock = this.locked();
    if (lock) {
      this.app.ui.notice(lock, { kind: 'error' });
      return undefined;
    }
    this.running++;
    this.setBusy(label);
    try {
      await this.flush();
      return await fn(git, this.vaultId);
    } catch (e) {
      this.report(e, label);
      return undefined;
    } finally {
      if (--this.running === 0) this.setBusy(null);
      await this.refresh();
    }
  }

  /** Shows a failure as a notice with its next step, and offers publish or pull where that helps. */
  report(e: unknown, label?: string): void {
    const info = gitError(e);
    const text = describeGitError(info, label, this.app.fs?.kind === 'remote');
    if (text.offer && this.onOffer) {
      this.onOffer(text.offer);
      return;
    }
    this.app.ui.notice(text.hint ? `${text.message}. ${text.hint}` : text.message, { kind: 'error', timeout: text.hint ? 10_000 : undefined });
  }

  toVaultPath(repoPath: string): string | null {
    const prefix = this.repo()?.prefix ?? '';
    if (!prefix) return repoPath;
    return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null;
  }

  toRepoPath(vaultPath: string): string {
    return (this.repo()?.prefix ?? '') + vaultPath;
  }
}

/** Saves every note with pending edits, the same flush the app runs before quitting. */
export async function flushNoteSaves(app: App): Promise<void> {
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
  const ws = app.workspace as unknown as { flush?: () => Promise<void> };
  pending.push(ws.flush?.() ?? Promise.resolve());
  await Promise.allSettled(pending);
}

const stores = new WeakMap<App, GitStoreImpl>();

/** The Git store of an app, created and started on first use. */
export function gitStore(app: App): GitStoreImpl {
  let s = stores.get(app);
  if (!s) {
    const native = window.tesseraNative?.git ?? null;
    s = new GitStoreImpl(app, native, nativeVaultId(app));
    stores.set(app, s);
    s.start();
  }
  return s;
}

export function disposeGitStore(app: App): void {
  stores.get(app)?.dispose();
  stores.delete(app);
}
