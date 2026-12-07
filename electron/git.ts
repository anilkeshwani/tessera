import { BrowserWindow, shell, type IpcMainInvokeEvent } from 'electron';
import { GitError } from './git/errors';
import { GitService } from './git/service';
import { GIT_METHODS, type GitMethod } from './remote/protocol';

type Handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => void;

export interface GitIpcDeps {
  handle: Handle;
  vaultPath(id: unknown): string;
  chooseFolder(win: BrowserWindow | null, options: Electron.OpenDialogOptions): Promise<string | null>;
  /** The main process's watcher table: keys starting with `${webContentsId}:` stop when that window closes. */
  watchers: Map<string, () => void>;
  /** Git for remote vaults, run by the server next to the files. */
  remote?: RemoteGitBackend;
}

export interface RemoteGitBackend {
  isRemote(id: unknown): boolean;
  call(e: IpcMainInvokeEvent, id: string, method: GitMethod, args: unknown[]): Promise<unknown>;
  /** Starts change notices for the sender's window; returns the stop function. */
  watch(e: IpcMainInvokeEvent, id: string): () => void;
}

/** What a handler calls: the local service, or an object of the same shape that forwards to the remote vault's server. */
type Backend = Pick<GitService, GitMethod>;

/** Errors cross IPC as `Error.message`, so every failure leaves here as the JSON of a GitErrorInfo. */
function wrap<A extends [string, ...unknown[]], R>(pick: (e: IpcMainInvokeEvent, id: unknown) => Backend, fn: (g: Backend, ...args: A) => Promise<R>): (e: IpcMainInvokeEvent, ...args: A) => Promise<R> {
  return async (e, ...args) => {
    try {
      return await fn(pick(e, args[0]), ...args);
    } catch (err) {
      if (err instanceof GitError) throw err;
      throw new GitError('FAILED', err instanceof Error ? err.message.split('\n')[0] : String(err), String(err));
    }
  };
}

export function registerGitIpc(d: GitIpcDeps): GitService {
  let dialogWin: BrowserWindow | null = null;
  const git = new GitService({
    vaultPath: (id) => d.vaultPath(id),
    trash: (abs) => shell.trashItem(abs),
    chooseFolder: () => d.chooseFolder(dialogWin, { title: 'Choose a folder for the new worktree', buttonLabel: 'Create worktree here', properties: ['openDirectory', 'createDirectory'] }),
  });
  const h = d.handle;
  const remote = d.remote;
  const forward = (e: IpcMainInvokeEvent, id: string): Backend =>
    Object.fromEntries(GIT_METHODS.map((m) => [m, (_id: string, ...args: unknown[]) => remote!.call(e, id, m, args)])) as unknown as Backend;
  const pick = (e: IpcMainInvokeEvent, id: unknown): Backend => (remote?.isRemote(id) ? forward(e, id as string) : git);
  const routed = <A extends [string, ...unknown[]], R>(fn: (g: Backend, ...args: A) => Promise<R>) => wrap(pick, fn);
  const watchFor = async (e: IpcMainInvokeEvent, id: string) => {
    const key = `${e.sender.id}:git:${id}`;
    if (d.watchers.has(key)) return;
    if (remote?.isRemote(id)) {
      d.watchers.set(key, remote.watch(e, id));
      return;
    }
    const sender = e.sender;
    d.watchers.set(key, () => {});
    try {
      const stop = await git.watch(id, () => !sender.isDestroyed() && sender.send('tessera:git-change', id));
      if (d.watchers.has(key)) d.watchers.set(key, stop);
      else stop();
    } catch {
      d.watchers.delete(key);
    }
  };

  h('git:repo-info', routed((g, id: string) => g.repoInfo(id)));
  h('git:init', routed((g, id: string) => g.init(id)));
  h('git:status', async (e, id: string) => {
    const st = await routed((g, i: string) => g.status(i))(e, id);
    void watchFor(e, id);
    return st;
  });
  h('git:diff', routed((g, id: string, req) => g.diff(id, req as never)));
  h('git:show-file', routed((g, id: string, ref: string, p: string) => g.showFile(id, ref, p)));
  h('git:stage', routed((g, id: string, ps: string[]) => g.stage(id, ps)));
  h('git:stage-all', routed((g, id: string) => g.stageAll(id)));
  h('git:unstage', routed((g, id: string, ps: string[]) => g.unstage(id, ps)));
  h('git:unstage-all', routed((g, id: string) => g.unstageAll(id)));
  h('git:discard', routed((g, id: string, ps: string[]) => g.discard(id, ps)));
  h('git:apply-patch', routed((g, id: string, patch: string, opts) => g.applyPatch(id, patch, opts as never)));
  h('git:commit', routed((g, id: string, opts) => g.commit(id, opts as never)));
  h('git:undo-last-commit', routed((g, id: string) => g.undoLastCommit(id)));
  h('git:log', routed((g, id: string, req) => g.log(id, req as never)));
  h('git:log-files', routed((g, id: string, req) => g.logFiles(id, req as never)));
  h('git:commit-details', routed((g, id: string, ref: string) => g.commitDetails(id, ref)));
  h('git:blame', routed((g, id: string, p: string) => g.blame(id, p)));
  h('git:branches', routed((g, id: string) => g.branches(id)));
  h('git:create-branch', routed((g, id: string, name: string, opts) => g.createBranch(id, name, opts as never)));
  h('git:checkout', routed((g, id: string, ref: string) => g.checkout(id, ref)));
  h('git:rename-branch', routed((g, id: string, a: string, b: string) => g.renameBranch(id, a, b)));
  h('git:delete-branch', routed((g, id: string, name: string, opts) => g.deleteBranch(id, name, opts as never)));
  h('git:merge', routed((g, id: string, ref: string) => g.merge(id, ref)));
  h('git:rebase', routed((g, id: string, onto: string) => g.rebase(id, onto)));
  h('git:cherry-pick', routed((g, id: string, refs: string[]) => g.cherryPick(id, refs)));
  h('git:revert', routed((g, id: string, ref: string) => g.revert(id, ref)));
  h('git:continue', routed((g, id: string) => g.continueOperation(id)));
  h('git:abort', routed((g, id: string) => g.abortOperation(id)));
  h('git:tags', routed((g, id: string) => g.tags(id)));
  h('git:create-tag', routed((g, id: string, name: string, opts) => g.createTag(id, name, opts as never)));
  h('git:delete-tag', routed((g, id: string, name: string) => g.deleteTag(id, name)));
  h('git:remotes', routed((g, id: string) => g.remotes(id)));
  h('git:add-remote', routed((g, id: string, name: string, url: string) => g.addRemote(id, name, url)));
  h('git:remove-remote', routed((g, id: string, name: string) => g.removeRemote(id, name)));
  h('git:set-remote-url', routed((g, id: string, name: string, url: string) => g.setRemoteUrl(id, name, url)));
  h('git:fetch', routed((g, id: string, opts) => g.fetch(id, opts as never)));
  h('git:pull', routed((g, id: string, opts) => g.pull(id, opts as never)));
  h('git:push', routed((g, id: string, opts) => g.push(id, opts as never)));
  h('git:stashes', routed((g, id: string) => g.stashes(id)));
  h('git:stash-push', routed((g, id: string, opts) => g.stashPush(id, opts as never)));
  h('git:stash-apply', routed((g, id: string, i: number) => g.stashApply(id, i)));
  h('git:stash-pop', routed((g, id: string, i: number) => g.stashPop(id, i)));
  h('git:stash-drop', routed((g, id: string, i: number) => g.stashDrop(id, i)));
  h('git:worktrees', routed((g, id: string) => g.worktrees(id)));
  h('git:worktree-add', async (e, id: string, opts) => {
    dialogWin = BrowserWindow.fromWebContents(e.sender);
    return routed((g, i: string) => g.worktreeAdd(i, opts as never))(e, id);
  });
  h('git:worktree-remove', routed((g, id: string, p: string, opts) => g.worktreeRemove(id, p, opts as never)));
  h('git:worktree-prune', routed((g, id: string) => g.worktreePrune(id)));
  h('git:worktree-repair', routed((g, id: string) => g.worktreeRepair(id)));
  return git;
}
