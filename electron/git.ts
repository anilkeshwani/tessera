import { BrowserWindow, shell, type IpcMainInvokeEvent } from 'electron';
import { GitError } from './git/errors';
import { GitService } from './git/service';

type Handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => void;

export interface GitIpcDeps {
  handle: Handle;
  vaultPath(id: unknown): string;
  chooseFolder(win: BrowserWindow | null, options: Electron.OpenDialogOptions): Promise<string | null>;
  /** The main process's watcher table: keys starting with `${webContentsId}:` stop when that window closes. */
  watchers: Map<string, () => void>;
}

/** Errors cross IPC as `Error.message`, so every failure leaves here as the JSON of a GitErrorInfo. */
function wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (e: IpcMainInvokeEvent, ...args: A) => Promise<R> {
  return async (_e, ...args) => {
    try {
      return await fn(...args);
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
  const watchFor = async (e: IpcMainInvokeEvent, id: string) => {
    const key = `${e.sender.id}:git:${id}`;
    if (d.watchers.has(key)) return;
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

  h('git:repo-info', wrap((id: string) => git.repoInfo(id)));
  h('git:init', wrap((id: string) => git.init(id)));
  h('git:status', async (e, id: string) => {
    const st = await wrap(() => git.status(id))(e);
    void watchFor(e, id);
    return st;
  });
  h('git:diff', wrap((id: string, req) => git.diff(id, req as never)));
  h('git:show-file', wrap((id: string, ref: string, p: string) => git.showFile(id, ref, p)));
  h('git:stage', wrap((id: string, ps: string[]) => git.stage(id, ps)));
  h('git:stage-all', wrap((id: string) => git.stageAll(id)));
  h('git:unstage', wrap((id: string, ps: string[]) => git.unstage(id, ps)));
  h('git:unstage-all', wrap((id: string) => git.unstageAll(id)));
  h('git:discard', wrap((id: string, ps: string[]) => git.discard(id, ps)));
  h('git:apply-patch', wrap((id: string, patch: string, opts) => git.applyPatch(id, patch, opts as never)));
  h('git:commit', wrap((id: string, opts) => git.commit(id, opts as never)));
  h('git:undo-last-commit', wrap((id: string) => git.undoLastCommit(id)));
  h('git:log', wrap((id: string, req) => git.log(id, req as never)));
  h('git:log-files', wrap((id: string, req) => git.logFiles(id, req as never)));
  h('git:commit-details', wrap((id: string, ref: string) => git.commitDetails(id, ref)));
  h('git:blame', wrap((id: string, p: string) => git.blame(id, p)));
  h('git:branches', wrap((id: string) => git.branches(id)));
  h('git:create-branch', wrap((id: string, name: string, opts) => git.createBranch(id, name, opts as never)));
  h('git:checkout', wrap((id: string, ref: string) => git.checkout(id, ref)));
  h('git:rename-branch', wrap((id: string, a: string, b: string) => git.renameBranch(id, a, b)));
  h('git:delete-branch', wrap((id: string, name: string, opts) => git.deleteBranch(id, name, opts as never)));
  h('git:merge', wrap((id: string, ref: string) => git.merge(id, ref)));
  h('git:rebase', wrap((id: string, onto: string) => git.rebase(id, onto)));
  h('git:cherry-pick', wrap((id: string, refs: string[]) => git.cherryPick(id, refs)));
  h('git:revert', wrap((id: string, ref: string) => git.revert(id, ref)));
  h('git:continue', wrap((id: string) => git.continueOperation(id)));
  h('git:abort', wrap((id: string) => git.abortOperation(id)));
  h('git:tags', wrap((id: string) => git.tags(id)));
  h('git:create-tag', wrap((id: string, name: string, opts) => git.createTag(id, name, opts as never)));
  h('git:delete-tag', wrap((id: string, name: string) => git.deleteTag(id, name)));
  h('git:remotes', wrap((id: string) => git.remotes(id)));
  h('git:add-remote', wrap((id: string, name: string, url: string) => git.addRemote(id, name, url)));
  h('git:remove-remote', wrap((id: string, name: string) => git.removeRemote(id, name)));
  h('git:set-remote-url', wrap((id: string, name: string, url: string) => git.setRemoteUrl(id, name, url)));
  h('git:fetch', wrap((id: string, opts) => git.fetch(id, opts as never)));
  h('git:pull', wrap((id: string, opts) => git.pull(id, opts as never)));
  h('git:push', wrap((id: string, opts) => git.push(id, opts as never)));
  h('git:stashes', wrap((id: string) => git.stashes(id)));
  h('git:stash-push', wrap((id: string, opts) => git.stashPush(id, opts as never)));
  h('git:stash-apply', wrap((id: string, i: number) => git.stashApply(id, i)));
  h('git:stash-pop', wrap((id: string, i: number) => git.stashPop(id, i)));
  h('git:stash-drop', wrap((id: string, i: number) => git.stashDrop(id, i)));
  h('git:worktrees', wrap((id: string) => git.worktrees(id)));
  h('git:worktree-add', async (e, id: string, opts) => {
    dialogWin = BrowserWindow.fromWebContents(e.sender);
    return wrap(() => git.worktreeAdd(id, opts as never))(e);
  });
  h('git:worktree-remove', wrap((id: string, p: string, opts) => git.worktreeRemove(id, p, opts as never)));
  h('git:worktree-prune', wrap((id: string) => git.worktreePrune(id)));
  h('git:worktree-repair', wrap((id: string) => git.worktreeRepair(id)));
  return git;
}
