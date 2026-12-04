import { GitCommitHorizontal, GitCompare, Play, TextWrap } from 'lucide';
import { lazy, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { Command } from '@/core/commands';
import { ICONS } from '@/ui/icons';
import * as act from './actions';
import type { OpenDiffSpec } from './api';
import { gitCommands } from './commands';
import { installGutter } from './gutter/controller';
import { openDiff, DIFF_VIEW, specOf } from './diff/open';
import { historyViewDefinition } from './history/view';
import { openHistory } from './history/open';
import { gitStatusBarItem } from './statusItem';
import { disposeGitStore, gitStore, type GitStoreImpl } from './store';
import './git.css';

const SourceControlPane = lazy(() => import('./pane/SourceControlPane').then((m) => ({ default: m.SourceControlPane })));
const DiffView = lazy(() => import('./diff/DiffView').then((m) => ({ default: m.DiffView })));

/** Icons only Git uses ship in this chunk instead of the startup registry. */
function registerIcons(): void {
  Object.assign(ICONS, { 'wrap-text': TextWrap, 'git-compare': GitCompare, 'git-commit-horizontal': GitCommitHorizontal, play: Play });
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** The commands this module owns. All run without a `check`, so the native menu can always fire them. */
function sourceControlCommands(app: App, store: GitStoreImpl): Command[] {
  const activeRepoPath = () => {
    const f = app.workspace.activeFile();
    return f ? store.toRepoPath(f) : null;
  };
  const withFile = (id: string, name: string, icon: string, fn: (repoPath: string, vaultPath: string) => unknown): Command => ({
    id,
    name,
    icon,
    check: (checking) => {
      const vp = app.workspace.activeFile();
      if (!vp || !store.repo()?.root) return false;
      if (!checking) void fn(store.toRepoPath(vp), vp);
      return true;
    },
  });
  const cmd = (id: string, name: string, icon: string, run: () => unknown): Command => ({ id, name, icon, run: () => void run() });
  const diff = (spec: OpenDiffSpec) => () => openDiff(app, spec);
  const fileOf = (repoPath: string) => store.status()?.files.find((f) => f.path === repoPath);

  return [
    cmd('git:open', 'Git: Open source control', 'git-branch', () => app.workspace.revealPane('git')),
    cmd('git:refresh', 'Git: Refresh', 'refresh-cw', () => store.refresh()),
    withFile('git:stage-file', 'Git: Stage current file', 'plus', (p) => act.stagePaths(store, [p])),
    withFile('git:unstage-file', 'Git: Unstage current file', 'minus', (p) => act.unstagePaths(store, [p])),
    cmd('git:stage-all', 'Git: Stage all changes', 'plus', () => store.run('Staging...', (git, id) => git.stageAll(id))),
    cmd('git:unstage-all', 'Git: Unstage all changes', 'minus', () => store.run('Unstaging...', (git, id) => git.unstageAll(id))),
    withFile('git:discard-file', 'Git: Discard changes in current file', 'undo-2', (p) => {
      const f = fileOf(p);
      if (!f || (!f.untracked && f.worktree === '.')) return app.ui.notice('The current file has no unstaged changes');
      return act.discard(app, store, [f]);
    }),
    cmd('git:discard-all', 'Git: Discard all changes', 'undo-2', () => act.discardAll(app, store)),
    cmd('git:commit', 'Git: Commit', 'check', () => act.commit(app, store)),
    cmd('git:commit-all', 'Git: Commit all', 'check', () => act.commit(app, store, { all: true })),
    cmd('git:commit-push', 'Git: Commit staged and push', 'upload', () => act.commit(app, store, { then: 'push' })),
    cmd('git:commit-sync', 'Git: Commit and sync', 'refresh-cw', () => act.commit(app, store, { then: 'sync' })),
    cmd('git:amend', 'Git: Amend last commit', 'pencil', () => act.commit(app, store, { amend: true })),
    cmd('git:undo-commit', 'Git: Undo last commit', 'undo-2', () => act.undoLastCommit(app, store)),
    cmd('git:commit-dated', 'Git: Commit all with dated message', 'calendar', () => act.commitAllDated(app, store)),
    cmd('git:pull-commit-push', 'Git: Pull, commit all and push', 'arrow-up-down', () => act.pullCommitAllPush(app, store)),
    cmd('git:push', 'Git: Push', 'upload', () => act.push(app, store)),
    cmd('git:force-push', 'Git: Force push (with lease)', 'upload', () => act.push(app, store, { forceWithLease: true })),
    cmd('git:pull', 'Git: Pull', 'download', () => act.pull(store)),
    cmd('git:pull-rebase', 'Git: Pull (rebase)', 'download', () => act.pull(store, { rebase: true })),
    cmd('git:pull-all-prune', 'Git: Pull from all remotes and prune', 'download', () => act.pull(store, { allPrune: true })),
    cmd('git:fetch', 'Git: Fetch', 'refresh-cw', () => act.fetch(store)),
    cmd('git:fetch-all-prune', 'Git: Fetch all and prune', 'refresh-cw', () => act.fetch(store, { all: true, prune: true })),
    cmd('git:sync', 'Git: Sync (pull, then push)', 'arrow-up-down', () => act.sync(app, store)),
    cmd('git:init', 'Git: Initialize repository', 'git-branch', () => {
      if (store.repo()?.root) return app.ui.notice('This vault is already in a Git repository');
      return act.initRepository(app, store);
    }),
    withFile('git:open-changes', 'Git: Open changes of current file', 'git-compare', (p, vp) =>
      openDiff(app, { request: { kind: 'worktree', paths: [p] }, title: `${baseName(vp)} (Working tree)`, actions: true }),
    ),
    cmd('git:open-staged', 'Git: Open staged changes', 'git-compare', diff({ request: { kind: 'staged' }, title: 'Staged changes', actions: true })),
    cmd('git:open-all-changes', 'Git: Open all changes', 'git-compare', diff({ request: { kind: 'head' }, title: 'All changes' })),
    cmd('git:open-last-commit', 'Git: Open changes of last commit', 'git-commit-horizontal', diff({ request: { kind: 'commit', ref: 'HEAD' }, title: 'Last commit' })),
  ];
}

export const gitFeature: Feature = {
  id: 'git',
  name: 'Source control',
  description: 'Stage, commit, push and review changes with the system git.',
  defaultOn: true,
  setup(app) {
    const native = window.tesseraNative?.git;
    if (!native) return;
    registerIcons();
    const store = gitStore(app);
    const deps = { openDiff, openHistory };
    store.onOffer = (offer) => {
      if (offer === 'publish') {
        void app.ui.confirm({ title: 'Publish branch?', message: 'This branch has no upstream branch. Publish it to the remote and set its upstream?', confirmLabel: 'Publish branch' }).then((ok) => ok && act.publish(app, store));
      } else {
        void app.ui.confirm({ title: 'Pull first?', message: 'The remote has commits you do not have. Pull them, then push again.', confirmLabel: 'Pull' }).then((ok) => ok && act.pull(store));
      }
    };
    const offs: (() => void)[] = [
      // Registered during setup, so the startup stub's pane delegates to it.
      app.workspace.registerPane({
        id: 'git',
        title: 'Source control',
        icon: 'git-branch',
        side: 'left',
        order: 15,
        component: () => (
          <Suspense fallback={<div class="lazy-placeholder" />}>
            <SourceControlPane app={app} store={store} />
          </Suspense>
        ),
      }),
      app.workspace.registerView({
        type: DIFF_VIEW,
        icon: 'git-compare',
        title: (s) => specOf(s.state)?.title ?? 'Changes',
        component: (props) => (
          <Suspense fallback={<div class="lazy-placeholder" />}>
            <DiffView app={app} store={store} leaf={props.leaf} />
          </Suspense>
        ),
      }),
      app.workspace.registerView(historyViewDefinition(app, store, deps)),
      app.workspace.registerStatusBarItem(gitStatusBarItem(app, store, deps, { onSync: () => void act.sync(app, store) })),
      installGutter(app, store),
    ];
    for (const c of [...sourceControlCommands(app, store), ...gitCommands(app, store, deps)]) offs.push(app.commands.register(c));
    return () => {
      offs.reverse().forEach((off) => off());
      disposeGitStore(app);
    };
  },
};
