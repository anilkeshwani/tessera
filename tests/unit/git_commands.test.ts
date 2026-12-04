// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createSignal } from 'solid-js';
import { gitCommands } from '@/features/git/commands';
import { fakeApp, fakeGit, fakeStore } from './git_history_testkit';
import type { GitStatus } from '@/platform/gitNative';

const REQUIRED = [
  'git:checkout', 'git:create-branch', 'git:create-branch-from', 'git:rename-branch', 'git:delete-branch', 'git:merge-branch',
  'git:rebase-branch', 'git:publish-branch', 'git:remotes', 'git:add-remote', 'git:remove-remote', 'git:tags', 'git:create-tag',
  'git:delete-tag', 'git:push-tags', 'git:copy-describe', 'git:show-history', 'git:show-file-history', 'git:stash',
  'git:stash-include-untracked', 'git:stash-list', 'git:stash-apply', 'git:stash-pop', 'git:stash-pop-latest', 'git:stash-drop',
  'git:cherry-pick', 'git:revert-commit', 'git:worktrees', 'git:worktree-add', 'git:worktree-remove', 'git:worktree-prune',
  'git:worktree-repair', 'git:toggle-blame', 'git:toggle-gutter', 'git:continue-operation', 'git:abort-operation',
];

function setup(status: Partial<GitStatus> = {}) {
  const fake = fakeGit();
  const h = fakeApp();
  const store = fakeStore(fake, status);
  const opened: unknown[] = [];
  const app = Object.assign(h.app as object, { workspace: { activeFile: () => 'Note.md', activeEditor: () => ({}) } }) as never;
  const cmds = gitCommands(app, store, { openDiff: () => {}, openHistory: (_a, o) => void opened.push(o) });
  return { cmds, opened, store, fake };
}

describe('gitCommands', () => {
  it('registers every command id the pane and menus use, named "Git: ..." in sentence case', () => {
    const { cmds } = setup();
    expect(cmds.map((c) => c.id).sort()).toEqual([...REQUIRED].sort());
    for (const c of cmds) {
      expect(c.name).toMatch(/^Git: [A-Z][a-z]/);
      expect(c.name).not.toMatch(/[–—]/);
    }
  });

  it('only offers operation commands while an operation waits', () => {
    const idle = setup();
    expect(idle.cmds.find((c) => c.id === 'git:continue-operation')!.check!(true)).toBe(false);
    const stopped = setup({ operation: 'cherry-pick' });
    expect(stopped.cmds.find((c) => c.id === 'git:abort-operation')!.check!(true)).toBe(true);
  });

  it('offers publish only for a branch without an upstream, and pop-latest only with stashes', () => {
    expect(setup().cmds.find((c) => c.id === 'git:publish-branch')!.check!(true)).toBe(false);
    expect(setup({ upstream: null }).cmds.find((c) => c.id === 'git:publish-branch')!.check!(true)).toBe(true);
    expect(setup().cmds.find((c) => c.id === 'git:stash-pop-latest')!.check!(true)).toBe(false);
    expect(setup({ stashCount: 2 }).cmds.find((c) => c.id === 'git:stash-pop-latest')!.check!(true)).toBe(true);
  });

  it('opens the file history with the repository path of the active note', () => {
    const { cmds, opened } = setup();
    cmds.find((c) => c.id === 'git:show-file-history')!.check!(false);
    expect(opened).toEqual([{ path: 'Note.md' }]);
  });

  it('hides everything that needs a repository outside one', () => {
    const fake = fakeGit();
    const h = fakeApp();
    const store = { ...fakeStore(fake), repo: createSignal({ gitAvailable: true, gitVersion: null, root: null, prefix: '' })[0] };
    const cmds = gitCommands(h.app, store, { openDiff: () => {}, openHistory: () => {} });
    expect(cmds.filter((c) => c.check!(true)).map((c) => c.id)).toEqual([]);
  });
});
