import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import type { GitStore, OpenDiff, OpenHistory } from './api';
import { createGitFlows } from './flows';
import { gitSettings, setGitSetting } from './gutter/settings';

/**
 * The Git commands that open pickers and prompts, show history and toggle editor markers. The
 * source control pane and the menus invoke them by id, so the ids stay as listed here.
 * Commands that need a repository hide from the palette until the vault is in one.
 */
export function gitCommands(app: App, store: GitStore, deps: { openDiff: OpenDiff; openHistory: OpenHistory }): Command[] {
  const flows = createGitFlows(app, store, deps);
  const inRepo = () => !!store.repo()?.root;
  const commit = () => inRepo() && !!store.status()?.head;
  // Worktree changes pick a local folder and delete or move folders on the host, which a remote vault cannot do safely.
  const local = () => inRepo() && app.fs.kind !== 'remote';

  const cmd = (id: string, name: string, icon: string, run: () => unknown, when: () => boolean = inRepo): Command => ({
    id,
    name,
    icon,
    check: (checking) => {
      if (!inRepo() || !when()) return false;
      if (!checking) void Promise.resolve(run()).catch((e) => app.ui.notice(e instanceof Error ? e.message : String(e), { kind: 'error' }));
      return true;
    },
  });

  const activeRepoPath = () => {
    const file = app.workspace.activeFile();
    return file ? store.toRepoPath(file) : null;
  };

  return [
    cmd('git:checkout', 'Git: Checkout to...', 'git-branch', () => flows.checkoutPicker()),
    cmd('git:create-branch', 'Git: Create branch...', 'git-branch', () => flows.createBranch()),
    cmd('git:create-branch-from', 'Git: Create branch from...', 'git-branch', () => flows.createBranchFrom(), commit),
    cmd('git:rename-branch', 'Git: Rename branch...', 'pencil', () => flows.renameBranch(), commit),
    cmd('git:delete-branch', 'Git: Delete branch...', 'trash-2', () => flows.deleteBranch(), commit),
    cmd('git:merge-branch', 'Git: Merge branch into current...', 'git-fork', () => flows.mergeBranch(), commit),
    cmd('git:rebase-branch', 'Git: Rebase current branch onto...', 'git-fork', () => flows.rebaseBranch(), commit),
    cmd('git:publish-branch', 'Git: Publish branch', 'upload', () => flows.publishBranch(), () => commit() && !!store.status()?.branch && !store.status()?.upstream),

    cmd('git:remotes', 'Git: Remotes...', 'git-fork', () => flows.remoteList()),
    cmd('git:add-remote', 'Git: Add remote...', 'plus', () => flows.addRemote()),
    cmd('git:remove-remote', 'Git: Remove remote...', 'trash-2', () => flows.removeRemote()),

    cmd('git:tags', 'Git: Tags...', 'tag', () => flows.tagList()),
    cmd('git:create-tag', 'Git: Create tag...', 'tag', () => flows.createTag(), commit),
    cmd('git:delete-tag', 'Git: Delete tag...', 'trash-2', () => flows.deleteTag()),
    cmd('git:push-tags', 'Git: Push tags', 'upload', () => flows.pushTags()),
    cmd('git:copy-describe', 'Git: Copy describe', 'clipboard-copy', () => flows.copyDescribe(), commit),

    cmd('git:show-history', 'Git: Show history', 'history', () => deps.openHistory(app), commit),
    {
      id: 'git:show-file-history',
      name: 'Git: Show history of current note',
      icon: 'history',
      check: (checking) => {
        const path = activeRepoPath();
        if (!inRepo() || !commit() || !path) return false;
        if (!checking) deps.openHistory(app, { path });
        return true;
      },
    },

    cmd('git:stash', 'Git: Stash', 'archive', () => flows.stash(false)),
    cmd('git:stash-include-untracked', 'Git: Stash (include untracked)', 'archive', () => flows.stash(true)),
    cmd('git:stash-list', 'Git: Stashes...', 'archive', () => flows.stashList()),
    cmd('git:stash-apply', 'Git: Apply stash...', 'download', () => flows.stashApply()),
    cmd('git:stash-pop', 'Git: Pop stash...', 'upload', () => flows.stashPop()),
    cmd('git:stash-pop-latest', 'Git: Pop latest stash', 'upload', () => flows.stashPopLatest(), () => inRepo() && (store.status()?.stashCount ?? 0) > 0),
    cmd('git:stash-drop', 'Git: Drop stash...', 'trash-2', () => flows.stashDrop()),

    cmd('git:cherry-pick', 'Git: Cherry-pick...', 'git-fork', () => flows.cherryPick(), commit),
    cmd('git:revert-commit', 'Git: Revert commit...', 'undo-2', () => flows.revertCommit(), commit),

    cmd('git:worktrees', 'Git: Worktrees...', 'folder-tree', () => flows.worktreeList()),
    cmd('git:worktree-add', 'Git: Add worktree...', 'folder-plus', () => flows.addWorktree(), () => local() && commit()),
    cmd('git:worktree-remove', 'Git: Remove worktree...', 'trash-2', () => flows.removeWorktree(), local),
    cmd('git:worktree-prune', 'Git: Prune worktrees', 'scissors', () => flows.pruneWorktrees(), local),
    cmd('git:worktree-repair', 'Git: Repair worktrees', 'wrench', () => flows.repairWorktrees(), local),

    cmd('git:toggle-blame', 'Git: Toggle blame for current note', 'info', () => setGitSetting(app, 'blame', !gitSettings(app).blame), () => inRepo() && !!app.workspace.activeEditor()),
    cmd('git:toggle-gutter', 'Git: Toggle change markers in the editor', 'align-left', () => setGitSetting(app, 'gutter', !gitSettings(app).gutter), inRepo),

    cmd('git:continue-operation', 'Git: Continue merge, rebase, cherry-pick or revert', 'play', () => flows.continueOperation(), () => !!store.status()?.operation),
    cmd('git:abort-operation', 'Git: Abort merge, rebase, cherry-pick or revert', 'x', () => flows.abortOperation(), () => !!store.status()?.operation),
  ];
}
