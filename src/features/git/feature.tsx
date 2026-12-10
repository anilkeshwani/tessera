import { GitCommitHorizontal, GitCompare, Play, TextWrap } from 'lucide';
import { lazy, Show, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { Command } from '@/core/commands';
import { ICONS } from '@/ui/icons';
import * as act from './actions';
import type { OpenDiffSpec } from './api';
import { diffTitle } from './diff/labels';
import { openNoteChanges } from './diff/noteDiff';
import { hasChanges, noteMenu } from './entryModel';
import { createNoteStats } from './gutter/noteStats';
import { gitCommands } from './commands';
import { installGutter } from './gutter/controller';
import { diffNavFor } from './diff/navigation';
import { openDiff, DIFF_VIEW, specOf } from './diff/open';
import { isDiagramDiff } from './diff/diagramDiffCheck';
import { historyViewDefinition } from './history/view';
import { openHistory } from './history/open';
import { gitStatusBarItem } from './statusItem';
import { disposeGitStore, gitStore, type GitStoreImpl } from './store';
import './git.css';
import { lazyComponent } from '@/ui/lazyComponent';

const SourceControlPane = lazy(() => import('./pane/SourceControlPane').then((m) => ({ default: m.SourceControlPane })));
const NoteChangesBadge = lazyComponent(() => import('./header/NoteChangesBadge').then((m) => ({ default: m.NoteChangesBadge })));
const DiffView = lazyComponent(() => import('./diff/DiffView').then((m) => ({ default: m.DiffView })));
const DiagramDiffHost = lazyComponent(() => import('./diff/diagramDiffHost').then((m) => ({ default: m.DiagramDiffHost })));

/** Icons only Git uses ship in this chunk instead of the startup registry. */
function registerIcons(): void {
  Object.assign(ICONS, { 'wrap-text': TextWrap, 'git-compare': GitCompare, 'git-commit-horizontal': GitCommitHorizontal, play: Play });
}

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

  const changeNav = (id: string, name: string, icon: string, dir: 1 | -1, key: Command['hotkeys']): Command => ({
    id,
    name,
    icon,
    hotkeys: key,
    check: (checking) => {
      const nav = diffNavFor(app.workspace.activeLeaf());
      if (!nav) return false;
      if (!checking) nav.change(dir);
      return true;
    },
  });

  return [
    changeNav('git:next-change', 'Git: Next change in diff', 'arrow-down', 1, [{ modifiers: [], key: 'F7' }]),
    changeNav('git:previous-change', 'Git: Previous change in diff', 'arrow-up', -1, [{ modifiers: ['Shift'], key: 'F7' }]),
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
    withFile('git:open-changes', 'Git: Open changes of current file', 'git-compare', (_p, vp) => openNoteChanges(app, store, vp)),
    cmd('git:open-staged', 'Git: Open staged changes', 'git-compare', diff({ request: { kind: 'staged' }, title: diffTitle.staged(), actions: true })),
    cmd('git:open-all-changes', 'Git: Open all changes', 'git-compare', diff({ request: { kind: 'head' }, title: diffTitle.head() })),
    cmd('git:open-last-commit', 'Git: Open changes of last commit', 'git-commit-horizontal', async () => {
      const head = store.status()?.head;
      if (!head) return app.ui.notice('This repository has no commits yet');
      const subject = await store.native?.commitDetails(store.vaultId, head).then((d) => d.commit.subject, () => '');
      openDiff(app, { request: { kind: 'commit', ref: head }, title: diffTitle.commit(head, { subject }) });
    }),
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
    const stats = createNoteStats();
    const probed = new Set<string>();
    const noHistory = new Set<string>();
    let probedHead: string | null = null;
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
        order: 40,
        badge: () => store.status()?.files.length ?? null,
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
            <Show when={isDiagramDiff(app, specOf(props.leaf.viewState().state)) && specOf(props.leaf.viewState().state)} keyed fallback={<DiffView app={app} store={store} leaf={props.leaf} />}>
              {(spec) => <DiagramDiffHost app={app} store={store} leaf={props.leaf} spec={spec} />}
            </Show>
          </Suspense>
        ),
      }),
      app.workspace.registerView(historyViewDefinition(app, store, deps)),
      app.workspace.registerStatusBarItem(gitStatusBarItem(app, store, deps, { onSync: () => void act.sync(app, store) })),
      app.workspace.registerHeaderItem({
        id: 'git:note-changes',
        order: 5,
        component: (p) => (
          <Show when={p.leaf.viewState().file && hasChanges(store.status(), store.toRepoPath(p.leaf.viewState().file!))}>
            <Suspense fallback={null}>
              <NoteChangesBadge app={app} store={store} stats={stats} leaf={p.leaf} />
            </Suspense>
          </Show>
        ),
      }),
      // Feeds the file explorer, the tab menu and the header's "More options" menu.
      app.workspace.registerFileMenu((paths) => {
        const head = store.status()?.head ?? null;
        if (head !== probedHead) {
          probedHead = head;
          probed.clear();
          noHistory.clear();
        }
        const only = paths.length === 1 && !app.vault.get(paths[0])?.isFolder ? paths[0] : null;
        if (!only || !store.repo()?.root) return [];
        const repoPath = store.toRepoPath(only);
        // Git has no cheap tracked-file list, so the first menu of a file probes its history and later menus hide Show history when it is empty.
        if (head && !probed.has(repoPath) && !hasChanges(store.status(), repoPath)) {
          probed.add(repoPath);
          void native.log(store.vaultId, { path: repoPath, limit: 1 }).then((r) => r.length || noHistory.add(repoPath), () => {});
        }
        return noteMenu({
          status: store.status(),
          noHistory,
          repoPaths: [repoPath],
          run: (what, repoPath) => (what === 'open-changes' ? void openNoteChanges(app, store, only) : deps.openHistory(app, { path: repoPath })),
        });
      }),
      installGutter(app, store, stats),
    ];
    for (const c of [...sourceControlCommands(app, store), ...gitCommands(app, store, deps)]) offs.push(app.commands.register(c));
    return () => {
      offs.reverse().forEach((off) => off());
      disposeGitStore(app);
    };
  },
};
