import type { App } from '@/core/app';
import type { GitStore } from '../api';
import * as branch from './branch';
import { copyText, type Ctx, type FlowDeps } from './ctx';
import * as ops from './operations';
import * as remotes from './remotes';
import * as stash from './stash';
import * as tags from './tags';
import * as worktrees from './worktrees';

export type { FlowDeps } from './ctx';

export interface GitFlows {
  checkoutPicker(): Promise<void>;
  checkoutRef(ref: string): Promise<void>;
  checkoutCommit(hash: string): Promise<void>;
  createBranch(from?: string): Promise<void>;
  createBranchFrom(): Promise<void>;
  renameBranch(): Promise<void>;
  deleteBranch(): Promise<void>;
  mergeBranch(): Promise<void>;
  rebaseBranch(): Promise<void>;
  publishBranch(): Promise<void>;
  remoteList(): Promise<void>;
  addRemote(): Promise<void>;
  removeRemote(): Promise<void>;
  tagList(): Promise<void>;
  createTag(ref?: string): Promise<void>;
  deleteTag(): Promise<void>;
  pushTags(): Promise<void>;
  copyDescribe(): Promise<void>;
  stash(includeUntracked: boolean): Promise<void>;
  stashList(): Promise<void>;
  stashApply(index?: number): Promise<void>;
  stashPop(index?: number): Promise<void>;
  stashPopLatest(): Promise<void>;
  stashDrop(index?: number): Promise<void>;
  viewStash(index: number): Promise<void>;
  cherryPick(hash?: string): Promise<void>;
  revertCommit(hash?: string): Promise<void>;
  worktreeList(): Promise<void>;
  addWorktree(): Promise<void>;
  removeWorktree(): Promise<void>;
  pruneWorktrees(): Promise<void>;
  repairWorktrees(): Promise<void>;
  continueOperation(): Promise<void>;
  abortOperation(): Promise<void>;
  copyHash(hash: string): Promise<void>;
}

const cache = new WeakMap<GitStore, GitFlows>();

/** The flows for one store. Repeated calls return the same object, so the history view and the commands share it. */
export function createGitFlows(app: App, store: GitStore, deps: FlowDeps): GitFlows {
  const hit = cache.get(store);
  if (hit) return hit;
  const ctx: Ctx = { app, store, deps };
  const withStash = async (index: number | undefined, fn: (c: Ctx, s?: import('@/platform/gitNative').GitStash) => Promise<void>) => {
    if (index === undefined) return fn(ctx);
    const list = (await store.native?.stashes(store.vaultId)) ?? [];
    const s = list.find((x) => x.index === index);
    if (s) return fn(ctx, s);
    app.ui.notice('That stash no longer exists', { kind: 'error' });
  };
  const flows: GitFlows = {
    checkoutPicker: () => branch.checkoutPicker(ctx),
    checkoutRef: (ref) => branch.checkoutRef(ctx, ref),
    checkoutCommit: (hash) => branch.checkoutCommit(ctx, hash),
    createBranch: (from) => branch.createBranch(ctx, from),
    createBranchFrom: () => branch.createBranchFrom(ctx),
    renameBranch: () => branch.renameBranch(ctx),
    deleteBranch: () => branch.deleteBranch(ctx),
    mergeBranch: () => branch.mergeBranch(ctx),
    rebaseBranch: () => branch.rebaseBranch(ctx),
    publishBranch: () => branch.publishBranch(ctx),
    remoteList: () => remotes.remoteList(ctx),
    addRemote: () => remotes.addRemote(ctx),
    removeRemote: () => remotes.removeRemote(ctx),
    tagList: () => tags.tagList(ctx),
    createTag: (ref) => tags.createTag(ctx, ref),
    deleteTag: () => tags.deleteTag(ctx),
    pushTags: () => tags.pushTags(ctx),
    copyDescribe: async () => {
      await store.refresh();
      const d = store.status()?.describe;
      if (!d) app.ui.notice('There is nothing to describe yet: the repository has no commits', { kind: 'error' });
      else await copyText(app, d, `Copied ${d}`);
    },
    stash: (u) => stash.stashChanges(ctx, u),
    stashList: () => stash.stashList(ctx),
    stashApply: (i) => withStash(i, stash.applyStash),
    stashPop: (i) => withStash(i, stash.popStash),
    stashPopLatest: () => stash.popLatestStash(ctx),
    stashDrop: (i) => withStash(i, stash.dropStash),
    viewStash: (i) => withStash(i, async (c, s) => s && stash.viewStash(c, s)),
    cherryPick: (h) => ops.cherryPick(ctx, h),
    revertCommit: (h) => ops.revertCommit(ctx, h),
    worktreeList: () => worktrees.worktreeList(ctx),
    addWorktree: () => worktrees.addWorktree(ctx),
    removeWorktree: () => worktrees.removeWorktree(ctx),
    pruneWorktrees: () => worktrees.pruneWorktrees(ctx),
    repairWorktrees: () => worktrees.repairWorktrees(ctx),
    continueOperation: () => ops.continueOperation(ctx),
    abortOperation: () => ops.abortOperation(ctx),
    copyHash: (hash) => copyText(app, hash, 'Copied the commit hash'),
  };
  cache.set(store, flows);
  return flows;
}
