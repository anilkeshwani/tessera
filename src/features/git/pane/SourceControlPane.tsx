import { createEffect, createMemo, createSignal, lazy, on, onCleanup, Show, untrack, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { watchLayout } from '@/core/skin/layout';
import type { GitCommit, GitFileChange } from '@/platform/gitNative';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { EmptyState, Skeleton } from '@/features/panes/shared/common';
import * as act from '../actions';
import { badgeOf, groupChanges, primaryAction, type GroupId } from '../commitState';
import { diffTitle } from '../diff/labels';
import { openDiff } from '../diff/open';
import { previousStatusPath } from '../entryModel';
import { openHistory } from '../history/open';
import { noGitText, type GitStoreImpl } from '../store';
import { paneRows, type PaneRow } from './tree';
import { glazeOf } from '@/features/skin/panes/folderColorState';

const CommitStrip = lazy(() => import('@/features/skin/panes/CommitStrip'));

const ROW_H = 26;
const TREE_KEY = 'tessera:git-pane-tree';
const OPERATION: Record<string, string> = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', bisect: 'Bisect' };

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function ago(sec: number): string {
  const s = Math.max(0, Math.round(Date.now() / 1000 - sec));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(sec * 1000).toLocaleDateString();
}

/** Runs a command another Git module registers, by id, so the pane does not import it. */
const runCommand = (app: App, id: string) => {
  if (!app.commands.execute(id)) app.ui.notice('That action is not available right now');
};

export function SourceControlPane(props: { app: App; store: GitStoreImpl }): JSX.Element {
  const { app, store } = props;
  const status = () => store.status();
  const repo = () => store.repo();
  const groups = createMemo(() => groupChanges(status()?.files ?? []));
  const [tree, setTreeSignal] = createSignal((() => {
    try {
      return localStorage.getItem(TREE_KEY) === '1';
    } catch {
      return false;
    }
  })());
  const setTree = (v: boolean) => {
    setTreeSignal(v);
    try {
      localStorage.setItem(TREE_KEY, v ? '1' : '0');
    } catch {
      // Lasts for the session.
    }
  };
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
  const rows = createMemo(() =>
    paneRows(
      [
        { g: 'merge', title: 'Merge changes', files: groups().merge },
        { g: 'staged', title: 'Staged changes', files: groups().staged },
        { g: 'changes', title: 'Changes', files: groups().changes },
      ],
      tree(),
      collapsed(),
    ),
  );
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = createSignal(-1);
  let anchor = -1;
  let list: VirtualListHandle | undefined;

  // Keep the cursor on the same row key across refreshes.
  let cursorKey: string | null = null;
  createEffect(
    on(rows, (rs) => {
      if (cursorKey) {
        const i = rs.findIndex((r) => r.key === cursorKey);
        setCursor(i >= 0 ? i : Math.min(untrack(cursor), rs.length - 1));
      }
      const keys = new Set(rs.map((r) => r.key));
      const sel = untrack(selected);
      if ([...sel].some((k) => !keys.has(k))) setSelected(new Set([...sel].filter((k) => keys.has(k))));
    }),
  );
  const moveCursor = (i: number) => {
    const rs = rows();
    if (!rs.length) return;
    const n = Math.max(0, Math.min(rs.length - 1, i));
    setCursor(n);
    cursorKey = rs[n].key;
    list?.scrollToIndex(n);
  };

  const isOutside = (f: GitFileChange) => store.toVaultPath(f.path) === null;
  const toggleCollapsed = (key: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  /** Files a row action applies to: the selection when the row is in it, else the row's own files. */
  const targetFiles = (r: PaneRow): { g: GroupId; files: GitFileChange[] } => {
    const sel = selected();
    if (sel.has(r.key) && sel.size > 1) {
      const files: GitFileChange[] = [];
      const seen = new Set<string>();
      for (const row of rows()) {
        if (!sel.has(row.key) || row.g !== r.g) continue;
        const fs = row.t === 'file' ? [row.file] : row.files;
        for (const f of fs) if (!seen.has(f.path) && seen.add(f.path)) files.push(f);
      }
      return { g: r.g, files };
    }
    return { g: r.g, files: r.t === 'file' ? [r.file] : r.files };
  };

  const openChanges = (g: GroupId, f: GitFileChange, target?: 'tab') => {
    const kind = g === 'staged' ? 'staged' : 'worktree';
    const title = kind === 'staged' ? diffTitle.staged(f.path) : diffTitle.worktree(f.path);
    openDiff(app, { request: { kind, paths: [f.path] }, oldPath: previousStatusPath(f, kind), title, actions: g === 'staged' || g === 'changes' }, { target });
  };
  const openNote = (f: GitFileChange) => {
    const p = store.toVaultPath(f.path);
    if (p === null || !app.vault.get(p)) {
      app.ui.notice(p === null ? 'This file is outside the vault folder; showing its changes instead' : 'The file was deleted');
      return;
    }
    void app.workspace.openFile(p);
  };

  const stage = (files: GitFileChange[]) => act.stagePaths(store, files.map((f) => f.path));
  const unstage = (files: GitFileChange[]) => act.unstagePaths(store, files.map((f) => f.path));
  const discardFiles = (files: GitFileChange[]) => act.discard(app, store, files);

  const fileMenu = (r: PaneRow): MenuItem[] => {
    const { g, files } = targetFiles(r);
    const one = files.length === 1 ? files[0] : null;
    const items: MenuItem[] = [];
    if (one) {
      items.push({ label: 'Open changes', icon: 'git-compare', onClick: () => openChanges(g, one) });
      items.push({ label: 'Open file', icon: 'file-text', disabled: isOutside(one) || one.worktree === 'D', onClick: () => openNote(one) });
      items.push({ type: 'separator' });
    }
    if (g === 'staged') items.push({ label: 'Unstage changes', icon: 'minus', onClick: () => void unstage(files) });
    else items.push({ label: g === 'merge' ? 'Mark as resolved' : 'Stage changes', icon: 'plus', onClick: () => void stage(files) });
    if (g === 'changes') items.push({ label: 'Discard changes', icon: 'undo-2', danger: true, onClick: () => void discardFiles(files) });
    items.push({ type: 'separator' });
    if (one) {
      items.push({ label: 'Copy path', icon: 'copy', onClick: () => void copy(one.path, 'Copied the path') });
      const vp = store.toVaultPath(one.path);
      const fs = app.fs as typeof app.fs & { reveal?: (p: string) => Promise<void> };
      if (vp !== null && fs.reveal) items.push({ label: isMac ? 'Reveal in Finder' : 'Show in system explorer', icon: 'folder-open', onClick: () => void fs.reveal!(vp).catch(() => app.ui.notice('Could not reveal the file', { kind: 'error' })) });
      if (one.untracked) items.push({ label: 'Add to .gitignore', icon: 'eye-off', onClick: () => void act.addToGitignore(app, store, one.path) });
      if (!one.untracked) items.push({ label: 'Show file history', icon: 'history', onClick: () => openHistory(app, { path: one.path }) });
    }
    return items;
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      app.ui.notice(what);
    } catch {
      app.ui.notice('Clipboard access was blocked', { kind: 'error' });
    }
  };

  // Clicks follow the explorer: plain click selects and opens the diff, Cmd toggles, Shift extends.
  const onRowClick = (e: MouseEvent, i: number) => {
    const r = rows()[i];
    if (!r) return;
    cursorKey = r.key;
    setCursor(i);
    if (e.shiftKey && anchor >= 0) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      setSelected(new Set(rows().slice(a, b + 1).filter((x) => x.t !== 'group').map((x) => x.key)));
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(r.key)) n.delete(r.key);
        else n.add(r.key);
        return n;
      });
      anchor = i;
      return;
    }
    anchor = i;
    if (r.t === 'group' || r.t === 'folder') {
      setSelected(new Set<string>());
      toggleCollapsed(r.key);
      return;
    }
    setSelected(new Set([r.key]));
    openChanges(r.g, r.file);
  };
  const onRowDblClick = (i: number) => {
    const r = rows()[i];
    if (r?.t !== 'file') return;
    if (isOutside(r.file)) return;
    openNote(r.file);
  };
  const onContextMenu = (e: MouseEvent, i: number) => {
    const r = rows()[i];
    if (!r) return;
    if (!selected().has(r.key)) setSelected(new Set(r.t === 'group' ? [] : [r.key]));
    if (r.t === 'group') return app.ui.menu(groupMenu(r.g), e);
    app.ui.menu(fileMenu(r), e);
  };
  const groupMenu = (g: GroupId): MenuItem[] => {
    if (g === 'staged') return [{ label: 'Unstage all changes', icon: 'minus', onClick: () => void act.unstagePaths(store, groups().staged.map((f) => f.path)) }];
    if (g === 'merge') return [{ label: 'Mark all as resolved', icon: 'plus', onClick: () => void stage(groups().merge) }];
    return [
      { label: 'Stage all changes', icon: 'plus', onClick: () => void store.run('Staging...', (git, id) => git.stageAll(id)) },
      { label: 'Discard all changes', icon: 'undo-2', danger: true, onClick: () => void act.discardAll(app, store) },
    ];
  };

  const onListKey = (e: KeyboardEvent) => {
    const rs = rows();
    const i = cursor();
    const r = rs[i];
    const extend = (n: number) => {
      if (anchor < 0) anchor = i < 0 ? 0 : i;
      moveCursor(n);
      const c = cursor();
      const [a, b] = [Math.min(anchor, c), Math.max(anchor, c)];
      setSelected(new Set(rs.slice(a, b + 1).filter((x) => x.t !== 'group').map((x) => x.key)));
    };
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        const n = i + (e.key === 'ArrowDown' ? 1 : -1);
        if (e.shiftKey) extend(n);
        else {
          moveCursor(i < 0 ? 0 : n);
          anchor = cursor();
          const c = rows()[cursor()];
          setSelected(new Set(c && c.t !== 'group' ? [c.key] : []));
        }
        return;
      }
      case 'Home':
      case 'End':
        e.preventDefault();
        moveCursor(e.key === 'Home' ? 0 : rs.length - 1);
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (r && r.t !== 'file') {
          e.preventDefault();
          const isCollapsed = collapsed().has(r.key);
          if ((e.key === 'ArrowLeft') !== isCollapsed) toggleCollapsed(r.key);
        }
        return;
      case 'Enter':
        e.preventDefault();
        if (r?.t === 'file') {
          if (isOutside(r.file)) openChanges(r.g, r.file);
          else openNote(r.file);
        } else if (r) toggleCollapsed(r.key);
        return;
      case ' ':
        e.preventDefault();
        if (r?.t === 'file') openChanges(r.g, r.file);
        return;
      case 'a':
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          setSelected(new Set(rs.filter((x) => x.t === 'file').map((x) => x.key)));
        }
        return;
      case 'ContextMenu':
        if (r) {
          e.preventDefault();
          const el = list?.element.querySelector<HTMLElement>(`[data-row="${i}"]`);
          const box = el?.getBoundingClientRect();
          if (r.t === 'group') app.ui.menu(groupMenu(r.g), { x: box?.left ?? 0, y: box?.bottom ?? 0 });
          else app.ui.menu(fileMenu(r), { x: box?.left ?? 0, y: box?.bottom ?? 0 });
        }
    }
  };

  // Hover actions per row. They sit over the row's right end, so showing them shifts nothing.
  const RowActions = (p: { r: PaneRow }) => {
    const stop = (fn: () => void) => (e: MouseEvent) => {
      e.stopPropagation();
      fn();
    };
    const files = () => targetFiles(p.r).files;
    return (
      <span class="gs-actions" onDblClick={(e) => e.stopPropagation()}>
        <Show when={p.r.t === 'file' && !isOutside((p.r as Extract<PaneRow, { t: 'file' }>).file)}>
          <IconButton icon="file-text" label="Open file" size={14} onClick={stop(() => openNote((p.r as Extract<PaneRow, { t: 'file' }>).file))} />
        </Show>
        <Show when={p.r.g === 'changes'}>
          <IconButton icon="undo-2" label={p.r.t === 'group' ? 'Discard all changes' : 'Discard changes'} size={14} onClick={stop(() => (p.r.t === 'group' ? void act.discardAll(app, store) : void discardFiles(files())))} />
        </Show>
        <Show
          when={p.r.g === 'staged'}
          fallback={<IconButton icon="plus" label={p.r.t === 'group' ? (p.r.g === 'merge' ? 'Mark all as resolved' : 'Stage all changes') : p.r.g === 'merge' ? 'Mark as resolved' : 'Stage changes'} size={14} onClick={stop(() => (p.r.t === 'group' && p.r.g === 'changes' ? void store.run('Staging...', (git, id) => git.stageAll(id)) : void stage(files())))} />}
        >
          <IconButton icon="minus" label={p.r.t === 'group' ? 'Unstage all changes' : 'Unstage changes'} size={14} onClick={stop(() => void unstage(files()))} />
        </Show>
      </span>
    );
  };

  const Row = (p: { r: PaneRow; i: () => number }) => {
    const r = p.r;
    const common = {
      'data-row': p.i(),
      onClick: (e: MouseEvent) => onRowClick(e, p.i()),
      onDblClick: () => onRowDblClick(p.i()),
      onContextMenu: (e: MouseEvent) => onContextMenu(e, p.i()),
    };
    if (r.t === 'group') {
      return (
        <div class="gs-row gs-group" classList={{ 'is-cursor': cursor() === p.i(), 'is-open': !collapsed().has(r.key) }} role="treeitem" aria-expanded={!collapsed().has(r.key)} {...common}>
          <Icon name="chevron-right" size={14} class="ps-chevron" />
          <span class="gs-group-title">{r.title}</span>
          <span class="gs-fill" />
          <RowActions r={r} />
          <span class="ps-count ps-badge">{r.count}</span>
        </div>
      );
    }
    if (r.t === 'folder') {
      return (
        <div class="gs-row gs-folder" classList={{ 'is-cursor': cursor() === p.i(), 'is-selected': selected().has(r.key), 'is-open': !collapsed().has(r.key) }} style={{ '--gs-depth': String(r.depth) }} role="treeitem" aria-expanded={!collapsed().has(r.key)} {...common}>
          <Icon name="chevron-right" size={14} class="ps-chevron" />
          <Icon name="folder" size={14} class="gs-folder-icon" />
          <span class="gs-name">{r.name}</span>
          <span class="gs-fill" />
          <RowActions r={r} />
        </div>
      );
    }
    const f = r.file;
    const badge = badgeOf(f, r.g);
    return (
      <div
        class="gs-row gs-file"
        classList={{ 'is-cursor': cursor() === p.i(), 'is-selected': selected().has(r.key), 'is-outside': isOutside(f), 'is-deleted': badge === 'D' }}
        style={{ '--gs-depth': String(r.depth) }}
        data-glaze={glazeOf(store.toVaultPath(f.path) ?? '') || undefined}
        role="treeitem"
        aria-selected={selected().has(r.key)}
        title={isOutside(f) ? `${f.path} (outside the vault folder)` : f.origPath ? `${f.origPath} → ${f.path}` : f.path}
        {...common}
      >
        <span class="gs-name">{baseName(f.path)}</span>
        <Show when={!tree()}>
          <span class="gs-dir">{dirName(f.path)}</span>
        </Show>
        <span class="gs-fill" />
        <RowActions r={r} />
        <span class={`gs-badge gs-badge-${badge}`} title={BADGE_TITLE[badge] ?? badge}>
          {badge}
        </span>
      </div>
    );
  };

  // Last commit, for the quiet empty state of a clean tree.
  const [lastCommit, setLastCommit] = createSignal<GitCommit | null>(null);
  createEffect(
    on(
      () => status()?.head,
      (head) => {
        if (!head || !store.native) return setLastCommit(null);
        void store.native.log(store.vaultId, { limit: 1 }).then(
          (c) => setLastCommit(c[0] ?? null),
          () => setLastCommit(null),
        );
      },
    ),
  );

  const moreMenu = (e: MouseEvent) => {
    const items: MenuItem[] = [
      { label: 'Pull', icon: 'download', onClick: () => void act.pull(store) },
      { label: 'Pull (rebase)', icon: 'download', onClick: () => void act.pull(store, { rebase: true }) },
      { label: 'Push', icon: 'upload', onClick: () => void act.push(app, store) },
      { label: 'Force push (with lease)...', icon: 'upload', danger: true, onClick: () => void act.push(app, store, { forceWithLease: true }) },
      { label: 'Fetch', icon: 'refresh-cw', onClick: () => void act.fetch(store) },
      { label: 'Fetch all and prune', icon: 'refresh-cw', onClick: () => void act.fetch(store, { all: true, prune: true }) },
      { type: 'separator' },
      { label: 'Stash', icon: 'archive', onClick: () => runCommand(app, 'git:stash') },
      { label: 'Stash (include untracked)', icon: 'archive', onClick: () => runCommand(app, 'git:stash-include-untracked') },
      { label: 'Pop latest stash', icon: 'upload', disabled: !status()?.stashCount, onClick: () => runCommand(app, 'git:stash-pop-latest') },
      { type: 'separator' },
      { label: 'Undo last commit', icon: 'undo-2', disabled: !status()?.head, onClick: () => void act.undoLastCommit(app, store) },
      { label: 'Discard all changes...', icon: 'undo-2', danger: true, disabled: !groups().changes.length, onClick: () => void act.discardAll(app, store) },
      { type: 'separator' },
      { label: 'Show history', icon: 'history', onClick: () => runCommand(app, 'git:show-history') },
      { label: 'Checkout to...', icon: 'git-branch', onClick: () => runCommand(app, 'git:checkout') },
      { label: 'Create branch...', icon: 'git-branch', onClick: () => runCommand(app, 'git:create-branch') },
      { type: 'separator' },
      { label: tree() ? 'View as list' : 'View as tree', icon: tree() ? 'list' : 'list-tree', onClick: () => setTree(!tree()) },
    ];
    app.ui.menu(items, e);
  };

  const branchLabel = () => {
    const s = status();
    if (!s) return '';
    if (s.branch) return s.branch;
    return s.head ? `Detached at ${s.head.slice(0, 7)}` : 'No commits yet';
  };

  return (
    <div class="gs" classList={{ 'is-busy': !!store.busy() }} style={{ '--gs-list-h': `${rows().length * ROW_H + 4}px` }}>
      <div class="gs-progress" aria-hidden="true" />
      <Show when={store.loaded()} fallback={<Skeleton rows={6} />}>
        <Show when={repo()?.gitAvailable !== false} fallback={<NoGit remote={props.app.fs.kind === 'remote'} found={repo()?.gitVersion ?? null} />}>
          <Show when={repo()?.root} fallback={<NotARepo app={app} store={store} error={store.readError()?.code === 'NO_REPO' ? null : store.readError()?.message ?? null} />}>
            <div class="ps-toolbar gs-toolbar">
              <span class="gs-branch" title={status()?.upstream ? `${branchLabel()} tracks ${status()!.upstream}` : branchLabel()}>
                <Icon name="git-branch" size={14} />
                <span class="gs-branch-name">{branchLabel()}</span>
                <Show when={(status()?.behind ?? 0) > 0}>
                  <span class="gs-ab" title={`${status()!.behind} to pull`}>
                    {status()!.behind}↓
                  </span>
                </Show>
                <Show when={(status()?.ahead ?? 0) > 0}>
                  <span class="gs-ab" title={`${status()!.ahead} to push`}>
                    {status()!.ahead}↑
                  </span>
                </Show>
              </span>
              <span class="ps-toolbar-fill" />
              <IconButton icon="check" label="Commit" size={16} disabled={!!store.busy()} onClick={() => void act.commit(app, store)} />
              <IconButton icon="refresh-cw" label="Refresh" size={16} class={store.busy() ? 'is-spinning' : ''} onClick={() => void store.refresh()} />
              <IconButton icon="arrow-up-down" label="Sync (pull, then push)" size={16} disabled={!!store.busy()} onClick={() => void act.sync(app, store)} />
              <IconButton icon="ellipsis" label="More actions" size={16} onClick={moreMenu} />
            </div>
            <Show when={store.busy()}>
              <div class="gs-busy" role="status">
                <span class="ps-spinner" />
                {store.busy()}
              </div>
            </Show>
            <Show when={store.locked()}>
              <div class="gs-banner">{store.locked()}</div>
            </Show>
            <Show when={status()?.operation}>
              {(op) => (
                <div class="gs-banner gs-operation">
                  <span>{OPERATION[op()] ?? op()} in progress</span>
                  <span class="gs-fill" />
                  <Button onClick={() => runCommand(app, 'git:abort-operation')}>Abort</Button>
                  <Button variant="primary" disabled={groups().merge.length > 0} onClick={() => runCommand(app, 'git:continue-operation')}>
                    Continue
                  </Button>
                </div>
              )}
            </Show>
            <CommitBox app={app} store={store} />
            <Show
              when={rows().length}
              fallback={
                <div class="gs-clean">
                  <div class="gs-clean-title">No changes</div>
                  <Show when={lastCommit()}>
                    {(c) => (
                      <div class="gs-clean-commit" title={c().subject}>
                        <span class="gs-hash">{c().hash.slice(0, 7)}</span> {c().subject}
                        <span class="gs-clean-date"> · {ago(c().authorDate)}</span>
                      </div>
                    )}
                  </Show>
                </div>
              }
            >
              <VirtualList items={rows()} rowHeight={ROW_H} class="gs-list" role="tree" aria-label="Changes" tabIndex={0} onKeyDown={onListKey} ref={(h) => (list = h)} padding={2}>
                {(r, i) => <Row r={r} i={i} />}
              </VirtualList>
            </Show>
            <CommitStrip app={app} store={store} />
          </Show>
        </Show>
      </Show>
    </div>
  );
}

const BADGE_TITLE: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Untracked', C: 'Conflict', T: 'Type changed' };

function NoGit(props: { remote: boolean; found: string | null }) {
  const text = () => noGitText({ ...props, mac: isMac });
  return (
    <EmptyState icon="triangle-alert" title={text().message}>
      <Show when={props.remote || props.found || !isMac} fallback={<>Tessera uses the git on your Mac. Install the Xcode command line tools with <code>xcode-select --install</code> in Terminal, or Homebrew git with <code>brew install git</code>, then reopen the vault.</>}>
        {text().hint}
      </Show>
    </EmptyState>
  );
}

function NotARepo(props: { app: App; store: GitStoreImpl; error: string | null }) {
  return (
    <EmptyState icon="git-branch" title={props.error ? 'Could not read the repository' : 'No repository'}>
      <Show when={!props.error} fallback={props.error}>
        This vault is not in a Git repository. Initialize one to track changes to your notes.
      </Show>
      <div class="ps-empty-action">
        <Show when={!props.error} fallback={<Button onClick={() => void props.store.reloadRepo()}>Try again</Button>}>
          <Button variant="primary" onClick={() => void act.initRepository(props.app, props.store)}>
            Initialize repository
          </Button>
        </Show>
      </div>
    </EmptyState>
  );
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

function CommitBox(props: { app: App; store: GitStoreImpl }) {
  const { app, store } = props;
  const [draft, setDraft] = createSignal(act.readDraft(store));
  let input!: HTMLTextAreaElement;
  const off = act.onDraftChange((s, text) => {
    if (s === store && text !== untrack(draft)) {
      setDraft(text);
      queueMicrotask(grow);
    }
  });
  onCleanup(off);
  const grow = () => {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  };
  const primary = () => primaryAction(store.status(), !!store.busy());
  const subjectLength = () => draft().split('\n', 1)[0].length;
  const runPrimary = () => {
    const p = primary();
    if (p.kind === 'publish') return void act.publish(app, store);
    if (p.kind === 'sync') return void act.sync(app, store);
    if (p.kind === 'commit' || p.kind === 'commit-all') return void act.commit(app, store);
  };
  const splitMenu = (e: MouseEvent) => {
    const el = e.currentTarget as HTMLElement;
    const box = el.getBoundingClientRect();
    app.ui.menu(
      [
        { label: 'Commit', onClick: () => void act.commit(app, store) },
        { label: 'Commit and push', onClick: () => void act.commit(app, store, { then: 'push' }) },
        { label: 'Commit and sync', onClick: () => void act.commit(app, store, { then: 'sync' }) },
        { label: 'Amend last commit', disabled: !store.status()?.head, onClick: () => void act.commit(app, store, { amend: true }) },
        { type: 'separator' },
        { label: 'Commit all with dated message', onClick: () => void act.commitAllDated(app, store) },
        { label: 'Pull, commit all and push', onClick: () => void act.pullCommitAllPush(app, store) },
      ],
      { x: box.left, y: box.bottom + 4 },
    );
  };
  const branch = () => store.status()?.branch;
  return (
    <div class="gs-commit">
      <textarea
        ref={(el) => {
          input = el;
          queueMicrotask(grow);
        }}
        class="gs-message"
        rows={1}
        value={draft()}
        spellcheck={true}
        placeholder={`Message (${isMac ? '⌘' : 'Ctrl+'}Enter to commit)`}
        aria-label="Commit message"
        onInput={(e) => {
          setDraft(e.currentTarget.value);
          act.writeDraft(store, e.currentTarget.value);
          grow();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void act.commit(app, store);
          }
        }}
      />
      <Show when={subjectLength() > 50}>
        <div class="gs-hint">Subject is {subjectLength()} characters; 50 or fewer reads best in logs</div>
      </Show>
      <div class="gs-commit-btns">
        <button type="button" class="btn btn-primary gs-primary" disabled={!primary().enabled} onClick={runPrimary}>
          <Icon name={primary().kind === 'sync' ? 'refresh-cw' : primary().kind === 'publish' ? 'upload' : 'check'} size={14} />
          <span>{primary().label}</span>
        </button>
        <button type="button" class="btn btn-primary gs-primary-more" aria-label="More commit actions" disabled={!!store.busy()} onClick={splitMenu}>
          <Icon name="chevron-down" size={14} />
        </button>
      </div>
    </div>
  );
}
