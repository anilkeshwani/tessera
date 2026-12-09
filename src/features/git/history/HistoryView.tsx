import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { FilterBox, EmptyState, Skeleton } from '@/features/panes/shared/common';
import type { GitCommit, GitCommitFile, GitLogRequest, GitStash } from '@/platform/gitNative';
import { Icon } from '@/ui/Icon';
import type { Leaf } from '@/ui/api';
import { Button, IconButton } from '@/ui/primitives/controls';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { gitError, type GitStore, type OpenDiff } from '../api';
import type { GitFlows } from '../flows';
import { CommitDetail } from './CommitDetail';
import { absoluteDate, relativeDate, shortHash, stashRef } from './format';
import { GraphCell, graphWidth } from './GraphCell';
import { emptyGraphState, layoutGraph, type GraphRow, type GraphState } from './layoutGraph';
import { RefChips } from './RefChips';
import { refChips } from './refs';
import { diffTitle } from '../diff/labels';

const PAGE = 200;
/** Rows below the viewport that trigger the next page. */
const LOOKAHEAD_ROWS = 80;
const ROW_COMPACT = 26;
const ROW_DETAILED = 44;
const WIDE_PX = 900;
const SIDEBAR_MIN_PX = 720;

interface Row {
  commit: GitCommit;
  graph?: GraphRow;
}

type ViewPrefs = { all?: boolean; tagsOnly?: boolean; compact?: boolean; sidebar?: boolean; path?: string | null };

function StashSidebar(props: { store: GitStore; flows: GitFlows; version: () => number }) {
  const [stashes] = createResource(
    () => props.version(),
    async () => (await props.store.native?.stashes(props.store.vaultId)) ?? ([] as GitStash[]),
  );
  return (
    <aside class="gh-side" aria-label="Stashes">
      <div class="gh-side-head">
        <span>Stashes</span>
        <Show when={stashes()?.length}>
          <span class="ps-count">{stashes()!.length}</span>
        </Show>
      </div>
      <div class="gh-side-list">
        <For each={stashes()} fallback={<div class="gh-note">No stashes. Use "Git: Stash" to set changes aside.</div>}>
          {(s) => (
            <div class="gh-stash" role="button" tabIndex={0} onClick={() => void props.flows.viewStash(s.index)} onKeyDown={(e) => e.key === 'Enter' && void props.flows.viewStash(s.index)}>
              <Icon name="archive" size={14} class="gh-stash-icon" />
              <span class="gh-stash-text">
                <span class="gh-stash-msg">{s.message || stashRef(s.index)}</span>
                <span class="gh-stash-meta">
                  {stashRef(s.index)}
                  {s.branch ? `, on ${s.branch}` : ''}, {relativeDate(s.date)}
                </span>
              </span>
              <span class="gh-stash-actions">
                <IconButton icon="download" label="Apply" size={14} onClick={(e) => (e.stopPropagation(), void props.flows.stashApply(s.index))} />
                <IconButton icon="upload" label="Pop" size={14} onClick={(e) => (e.stopPropagation(), void props.flows.stashPop(s.index))} />
                <IconButton icon="trash-2" label="Drop" size={14} onClick={(e) => (e.stopPropagation(), void props.flows.stashDrop(s.index))} />
              </span>
            </div>
          )}
        </For>
      </div>
    </aside>
  );
}

export function HistoryView(props: { app: App; store: GitStore; flows: GitFlows; openDiff: OpenDiff; leaf: Leaf }) {
  const { app, store, flows, leaf } = props;
  const prefs = () => (leaf.viewState().state ?? {}) as ViewPrefs;
  const path = () => (typeof prefs().path === 'string' && prefs().path ? (prefs().path as string) : null);
  const showAll = () => prefs().all ?? true;
  const tagsOnly = () => prefs().tagsOnly ?? false;
  const compact = () => prefs().compact ?? true;
  const [search, setSearch] = createSignal('');
  const [author, setAuthor] = createSignal('');
  const [appliedSearch, setAppliedSearch] = createSignal('');
  const [appliedAuthor, setAppliedAuthor] = createSignal('');
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const applyFilters = (s: string, a: string) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      setAppliedSearch(s.trim());
      setAppliedAuthor(a.trim());
    }, 250);
  };
  onCleanup(() => clearTimeout(debounceTimer));

  const filtered = () => !!(path() || tagsOnly() || appliedSearch() || appliedAuthor());
  const rowHeight = () => (compact() ? ROW_COMPACT : ROW_DETAILED);

  const [rows, setRows] = createSignal<Row[]>([]);
  const [lanes, setLanes] = createSignal(1);
  const [phase, setPhase] = createSignal<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = createSignal('');
  const [hasMore, setHasMore] = createSignal(false);
  const [paging, setPaging] = createSignal(false);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [remotes, setRemotes] = createSignal<ReadonlySet<string>>(new Set(['origin']));
  const [now, setNow] = createSignal(Date.now());
  const [width, setWidth] = createSignal(1000);
  const [version, setVersion] = createSignal(0);
  let graphState: GraphState = emptyGraphState();
  let seq = 0;
  let list: VirtualListHandle | undefined;
  let root!: HTMLDivElement;

  const request = (skip: number, limit: number): GitLogRequest => ({
    limit,
    skip,
    all: showAll() && !path() ? true : undefined,
    tagsOnly: tagsOnly() || undefined,
    path: path() ?? undefined,
    search: appliedSearch() || undefined,
    author: appliedAuthor() || undefined,
  });

  const toRows = (commits: GitCommit[], withGraph: boolean): Row[] => {
    if (!withGraph) return commits.map((commit) => ({ commit }));
    const out = layoutGraph(commits, graphState);
    graphState = out.state;
    setLanes((l) => Math.max(l, out.width));
    return commits.map((commit, i) => ({ commit, graph: out.rows[i] }));
  };

  /** Reads the first page (or, on a background refresh, as many rows as are loaded) and replaces the list. */
  const reload = async (background: boolean) => {
    const my = ++seq;
    const git = store.native;
    if (!git) return;
    if (!background) {
      setPhase('loading');
      setRows([]);
    }
    const want = background ? Math.min(Math.max(rows().length, PAGE), 1000) : PAGE;
    try {
      const commits = await git.log(store.vaultId, request(0, want));
      if (my !== seq) return;
      graphState = emptyGraphState();
      setLanes(1);
      const next = toRows(commits, !filtered());
      setRows(next);
      setHasMore(commits.length >= want);
      setPhase('ready');
      if (!background && !selected() && next.length) setSelected(next[0].commit.hash);
    } catch (e) {
      if (my !== seq) return;
      setError(gitError(e).message);
      setPhase('error');
    }
  };

  const loadMore = async () => {
    const git = store.native;
    if (!git || paging() || !hasMore() || phase() !== 'ready') return;
    const my = seq;
    setPaging(true);
    try {
      const skip = rows().length;
      const commits = await git.log(store.vaultId, request(skip, PAGE));
      if (my !== seq) return;
      const next = toRows(commits, !filtered());
      setRows((r) => r.concat(next));
      setHasMore(commits.length >= PAGE);
    } catch (e) {
      if (my === seq) {
        setHasMore(false);
        app.ui.notice(gitError(e).message, { kind: 'error' });
      }
    } finally {
      setPaging(false);
    }
  };

  const nearEnd = (top: number) => {
    const h = list?.element.clientHeight ?? 600;
    if (top + h + rowHeight() * LOOKAHEAD_ROWS >= rows().length * rowHeight()) void loadMore();
  };

  // A short first page that does not fill the viewport asks for the next one.
  createEffect(() => {
    rows();
    if (phase() === 'ready' && hasMore() && !paging()) queueMicrotask(() => nearEnd(list?.element.scrollTop ?? 0));
  });

  createEffect(
    on(
      () => [path(), showAll(), tagsOnly(), appliedSearch(), appliedAuthor(), store.repo()?.root] as const,
      () => void reload(false),
    ),
  );

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      setVersion((v) => v + 1);
      void reload(true);
    }, 400);
  };
  onCleanup(() => clearTimeout(refreshTimer));
  createEffect(on(() => `${store.status()?.head}|${store.status()?.stashCount}`, scheduleRefresh, { defer: true }));

  onMount(() => {
    const git = store.native;
    if (git) {
      const off = git.onChange(() => scheduleRefresh());
      onCleanup(off);
      void git
        .remotes(store.vaultId)
        .then((r) => r.length && setRemotes(new Set(r.map((x) => x.name))))
        .catch(() => {});
    }
    const ro = new ResizeObserver(() => setWidth(root.clientWidth));
    ro.observe(root);
    setWidth(root.clientWidth);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => {
      ro.disconnect();
      clearInterval(tick);
    });
  });

  const selectedRow = createMemo(() => {
    const h = selected();
    return h ? rows().find((r) => r.commit.hash === h) ?? null : null;
  });
  const wide = () => width() >= WIDE_PX;
  const sidebarOn = () => (prefs().sidebar ?? true) && width() >= SIDEBAR_MIN_PX;
  const headHash = () => store.status()?.head ?? null;

  const select = (hash: string) => {
    setSelected(hash);
    const i = rows().findIndex((r) => r.commit.hash === hash);
    if (i >= 0) list?.scrollToIndex(i);
  };

  const openChanges = (hash: string, file?: GitCommitFile) => {
    const row = rows().find((r) => r.commit.hash === hash);
    const subject = row?.commit.subject ?? '';
    const title = diffTitle.commit(hash, { path: file?.path, subject });
    props.openDiff(app, { request: { kind: 'commit', ref: hash, paths: file && [file.path] }, oldPath: file?.origPath, title });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const list_ = rows();
    if (!list_.length) return;
    const at = Math.max(0, list_.findIndex((r) => r.commit.hash === selected()));
    const page = Math.max(1, Math.floor((list?.element.clientHeight ?? 400) / rowHeight()) - 1);
    let next = at;
    if (e.key === 'ArrowDown') next = Math.min(list_.length - 1, at + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, at - 1);
    else if (e.key === 'PageDown') next = Math.min(list_.length - 1, at + page);
    else if (e.key === 'PageUp') next = Math.max(0, at - page);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list_.length - 1;
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (selected()) openChanges(selected()!);
      return;
    } else return;
    e.preventDefault();
    select(list_[next].commit.hash);
    nearEnd((list?.element.scrollTop ?? 0) + page * rowHeight());
  };

  const rowMenu = (c: GitCommit, ev: MouseEvent) => {
    ev.preventDefault();
    setSelected(c.hash);
    app.ui.menu(
      [
        { label: 'Open changes', icon: 'file-search', onClick: () => openChanges(c.hash) },
        { label: 'Copy hash', icon: 'copy', onClick: () => void flows.copyHash(c.hash) },
        { type: 'separator' },
        { label: 'Cherry-pick', icon: 'git-fork', onClick: () => void flows.cherryPick(c.hash) },
        { label: 'Revert commit', icon: 'undo-2', onClick: () => void flows.revertCommit(c.hash) },
        { type: 'separator' },
        { label: 'Checkout (detached)', icon: 'git-branch', onClick: () => void flows.checkoutCommit(c.hash) },
        { label: 'Create branch here...', icon: 'plus', onClick: () => void flows.createBranch(c.hash) },
        { label: 'Create tag here...', icon: 'tag', onClick: () => void flows.createTag(c.hash) },
      ],
      ev,
    );
  };

  const patch = (p: Partial<ViewPrefs>) => leaf.patchState(p as Record<string, unknown>);
  const graphPx = createMemo(() => graphWidth(lanes()));
  const withGraph = () => !filtered();
  const describe = () => store.status()?.describe ?? null;

  const renderRow = (row: Row) => {
    const c = row.commit;
    const chips = () => refChips(c.refs, remotes());
    return (
      <div
        class="gh-row"
        classList={{ 'is-selected': selected() === c.hash, 'is-detailed': !compact() }}
        role="option"
        aria-selected={selected() === c.hash}
        onClick={() => setSelected(c.hash)}
        onDblClick={() => openChanges(c.hash)}
        onContextMenu={(e) => rowMenu(c, e)}
      >
        <Show when={withGraph() && row.graph}>{(g) => <GraphCell row={g()} height={rowHeight()} width={graphPx()} head={c.hash === headHash()} />}</Show>
        <div class="gh-row-main">
          <div class="gh-row-line">
            <Show when={chips().length}>
              <RefChips chips={chips()} />
            </Show>
            <span class="gh-subject" title={c.subject}>
              {c.subject || '(no message)'}
            </span>
          </div>
          <Show when={!compact()}>
            <div class="gh-row-meta">
              <span>{c.authorName}</span>
              <span class="gh-dot" />
              <span class="gh-hash-s">{shortHash(c.hash)}</span>
            </div>
          </Show>
        </div>
        <Show when={compact()}>
          <span class="gh-author" title={`${c.authorName} <${c.authorEmail}>`}>
            {c.authorName}
          </span>
        </Show>
        <span class="gh-date" title={absoluteDate(c.authorDate)}>
          {(now(), relativeDate(c.authorDate))}
        </span>
      </div>
    );
  };

  const notRepo = () => store.repo() && store.repo()!.root === null;
  const empty = () => phase() === 'ready' && rows().length === 0;

  return (
    <div class="gh-root" classList={{ 'is-wide': wide(), 'is-narrow': width() < 640 }} ref={root}>
      <div class="gh-toolbar">
        <div class="gh-title">
          <Icon name="history" size={14} />
          <span>{path() ? 'History of' : 'History'}</span>
          <Show when={path()}>
            <span class="gh-path-chip" title={path()!}>
              {path()!.replace(/^.*\//, '')}
              <button type="button" class="gh-path-clear" aria-label="Show the history of the whole repository" onClick={() => patch({ path: null })}>
                <Icon name="x" size={12} />
              </button>
            </span>
          </Show>
          <Show when={describe()}>
            <span class="gh-describe" title="git describe --tags --always --dirty">
              {describe()}
            </span>
          </Show>
        </div>
        <div class="gh-filters">
          <FilterBox value={search()} placeholder="Search messages" onInput={(v) => (setSearch(v), applyFilters(v, author()))} />
          <FilterBox value={author()} placeholder="Author" onInput={(v) => (setAuthor(v), applyFilters(search(), v))} />
        </div>
        <div class="gh-toggles">
          <IconButton icon="git-fork" label="All branches" active={showAll() && !path()} disabled={!!path()} onClick={() => patch({ all: !showAll() })} />
          <IconButton icon="tag" label="Tagged commits only" active={tagsOnly()} onClick={() => patch({ tagsOnly: !tagsOnly() })} />
          <IconButton icon={compact() ? 'layout-list' : 'rows-2'} label={compact() ? 'Detailed rows' : 'Compact rows'} onClick={() => patch({ compact: !compact() })} />
          <IconButton icon="archive" label="Stashes" active={sidebarOn()} onClick={() => patch({ sidebar: !(prefs().sidebar ?? true) })} />
          <IconButton icon="refresh-cw" label="Refresh" onClick={() => (setVersion((v) => v + 1), void reload(true))} />
        </div>
      </div>
      <div class="gh-body">
        <Show when={sidebarOn() && !notRepo()}>
          <StashSidebar store={store} flows={flows} version={version} />
        </Show>
        <div class="gh-main">
          <Show when={!notRepo() && store.native} fallback={<EmptyState icon="git-branch" title={store.native ? 'This vault is not in a Git repository' : 'Git is available in the desktop app'}>{store.native ? 'Initialize a repository from the Source control pane to see history.' : undefined}</EmptyState>}>
            <Show when={phase() !== 'error'} fallback={<EmptyState icon="triangle-alert" title="Could not read the history"><span>{error()}</span><div class="ps-empty-action"><Button onClick={() => void reload(false)}>Try again</Button></div></EmptyState>}>
              <Show when={phase() === 'ready'} fallback={<Skeleton rows={8} />}>
                <Show
                  when={!empty()}
                  fallback={
                    <EmptyState icon="history" title={filtered() ? 'No commits match' : 'No commits yet'}>
                      {filtered() ? 'Change or clear the filters to see more of the history.' : 'Commit your first changes from the Source control pane.'}
                    </EmptyState>
                  }
                >
                  <VirtualList
                    class="gh-list"
                    items={rows()}
                    rowHeight={rowHeight()}
                    overscan={12}
                    role="listbox"
                    tabIndex={0}
                    aria-label="Commits"
                    onKeyDown={onKeyDown}
                    onScroll={nearEnd}
                    ref={(h) => (list = h)}
                  >
                    {(row) => renderRow(row)}
                  </VirtualList>
                  <Show when={paging()}>
                    <div class="gh-paging">Loading more commits...</div>
                  </Show>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
        <Show when={selectedRow()}>
          {(r) => (
            <CommitDetail
              app={app}
              store={store}
              flows={flows}
              commit={r().commit}
              actions={{ openChanges, select, chips: (c) => refChips(c.refs, remotes()) }}
            />
          )}
        </Show>
      </div>
    </div>
  );
}
