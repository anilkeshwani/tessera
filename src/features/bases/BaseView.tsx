import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch, untrack } from 'solid-js';
import type { App } from '@/core/app';
import { fold } from '@/core/search/fold';
import type { Leaf, ViewProps } from '@/ui/api';
import { Icon } from '@/ui/primitives';
import './bases.css';
import { BoardLayout } from './BoardLayout';
import { CalendarLayout } from './CalendarLayout';
import { CardsLayout } from './CardsLayout';
import { createBaseController, type BaseController } from './controller';
import { toStr, type EvalResult, type ResultRow } from './engine';
import { DatabaseHeader } from './Header';
import type { LayoutProps } from './layout';
import { ListLayout } from './ListLayout';
import { Peek, type PeekPlacement } from './Peek';
import { TableLayout } from './TableLayout';
import { LAYOUTS, layoutOf } from './viewOptions';
import { historyKey } from './editHistory';

export interface BaseSurfaceProps {
  app: App;
  ctl: BaseController;
  sourcePath: string;
  embed?: boolean;
  /** Hide the view tabs, because the embed names one view. */
  fixedView?: boolean;
  onViewChange?: (name: string) => void;
  /** The tab that shows this database as its file. Embeds find their host tab from the DOM. */
  leaf?: Leaf;
}

/** Rows whose title or any shown value contains every word of `q`. Runs over the view's result only. */
export function searchResult(r: EvalResult, q: string): EvalResult {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return r;
  const hit = (row: ResultRow) => {
    const text = fold(`${row.file.rec.basename} ${row.cells.map((c) => toStr(c)).join(' ')}`);
    return words.every((w) => text.includes(w));
  };
  const rows = r.rows.filter(hit);
  const sum = r.summarizeRows;
  const groups = r.groups ? r.groups.map((g) => { const gr = g.rows.filter(hit); return { ...g, rows: gr, summaries: sum ? sum(gr) : g.summaries }; }).filter((g) => g.rows.length) : null;
  return { ...r, rows, groups, summaries: sum ? sum(rows) : r.summaries };
}

/** Title, tabs, toolbar, pills and the active layout. Shared by the tab view, embeds and code blocks. */
export function BaseSurface(props: BaseSurfaceProps) {
  const { app, ctl } = props;
  let root!: HTMLDivElement;
  // A database tab gets its peek back after a switch to another tab and back.
  const restored = props.leaf?.peekFile() ?? null;
  const [peek, setPeekRaw] = createSignal<string | null>(restored && app.vault.get(restored) ? restored : null);
  if (restored && !peek()) props.leaf?.setPeekFile(null);
  const [placement, setPlacement] = createSignal<{ kind: PeekPlacement; mount?: Node; leaf?: Leaf }>({ kind: 'docked', leaf: props.leaf });
  let opener: HTMLElement | null = null;
  let revealFrame = 0;
  const setPeek = (path: string | null) => {
    if (path && !peek()) {
      const el = document.activeElement;
      // Focus goes back to the grid, card or list row, since a row's own buttons hide without hover.
      opener = el instanceof HTMLElement && root.contains(el) ? (el.closest<HTMLElement>('.db-scroll, .db-card, .db-list-row') ?? el) : null;
      if (props.embed) {
        const host = root.closest<HTMLElement>('.ws-leaf');
        const mount = host?.querySelector('.ws-leaf-content') ?? undefined;
        const leaf = app.workspace.leaves().find((l) => l.id === host?.dataset.leaf);
        setPlacement(mount ? { kind: 'overlay', mount, leaf } : { kind: 'sheet', leaf });
      }
    }
    setPeekRaw(path);
    cancelAnimationFrame(revealFrame);
    if (path && !props.embed) revealFrame = requestAnimationFrame(() => {
      const item = root.querySelector<HTMLElement>('.is-peeked');
      const target = item?.querySelector<HTMLElement>('.db-td.is-first') ?? item;
      if (root.clientWidth && target) target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    });
  };
  const closePeek = () => {
    setPeek(null);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  };
  // The sidebars describe the peeked note while the peek is open. Clearing leaves a peek that another
  // embed in the same note has since opened alone.
  createEffect(
    on(peek, (p, prev) => {
      const leaf = untrack(placement).leaf;
      if (p) leaf?.setPeekFile(p);
      else if (prev && leaf?.peekFile() === prev) leaf.setPeekFile(null);
    }),
  );
  // Two embeds in one note share its tab: when the other one peeks, this one's peek closes.
  if (props.embed) {
    createEffect(() => {
      const shown = placement().leaf?.peekFile();
      const own = untrack(peek);
      if (own && shown !== own) setPeekRaw(null);
    });
  }
  onCleanup(() => {
    cancelAnimationFrame(revealFrame);
    const leaf = placement().leaf;
    if (props.embed && leaf && leaf.peekFile() === peek()) leaf.setPeekFile(null);
  });
  const [boardToolbar, setBoardToolbar] = createSignal<HTMLElement>();
  const [search, setSearchRaw] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [filterRequest, setFilterRequest] = createSignal<{ id: string; n: number } | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const setSearch = (q: string) => {
    setSearchRaw(q);
    clearTimeout(timer);
    // Debounced so a burst of keys filters the rows once.
    timer = setTimeout(() => setQuery(q.trim()), 120);
  };

  const views = () => ctl.def().views;
  const select = (i: number) => {
    ctl.setViewIndex(i);
    props.onViewChange?.(views()[i]?.name ?? '');
  };
  const layout = () => layoutOf(ctl.view());
  const unsupported = () => {
    const t = ctl.view()?.type;
    return t && !LAYOUTS.some((entry) => entry.type === t) ? t : null;
  };
  const shown = createMemo(() => {
    const r = ctl.result();
    return r ? searchResult(r, query()) : null;
  });
  const hasViewFilters = () => ctl.view()?.filters !== undefined;
  const hasFilters = () => hasViewFilters() || ctl.def().filters !== undefined;

  const newPage = async (extra?: Record<string, unknown>, where: 'peek' | 'tab' = 'peek', folder?: string) => {
    const path = await ctl.createNote(extra, folder);
    if (!path) return;
    if (where === 'tab') void app.workspace.openFile(path, { target: 'tab' });
    else setPeek(path);
  };
  const addFilter = (id: string) => setFilterRequest((r) => ({ id, n: (r?.n ?? 0) + 1 }));

  const layoutProps = (result: EvalResult): LayoutProps => ({
    app,
    ctl,
    result,
    sourcePath: props.sourcePath,
    embed: props.embed,
    peek: (p) => setPeek(p),
    peeked: peek,
    newPage: (extra, folder) => void newPage(extra, 'peek', folder),
    searching: !!query(),
    addFilter,
  });

  const EmptyState = () => (
    <div class="db-state" classList={{ 'is-compact': props.embed }}>
      <Show
        when={!query()}
        fallback={
          <>
            <Icon name="search" size={26} class="db-state-icon" />
            <div class="db-state-title">No pages match “{query()}”</div>
            <div class="db-state-actions">
              <button type="button" class="db-btn" onClick={() => setSearch('')}>Clear search</button>
            </div>
          </>
        }
      >
        <Icon name="database" size={26} class="db-state-icon" />
        <div class="db-state-title">{hasFilters() ? 'No pages match the filters of this view' : 'No pages yet'}</div>
        <div class="db-state-text">
          {hasFilters() ? 'Change a filter or add a page that matches.' : 'Pages are notes whose properties fill the columns. Add one, or narrow which notes appear with a filter.'}
        </div>
        <Show when={ctl.writable()}>
          <div class="db-state-actions">
            <button type="button" class="db-btn is-primary" onClick={() => void newPage()}>
              <Icon name="plus" size={14} /> New page
            </button>
            <button type="button" class="db-btn" onClick={() => addFilter('file.name')}>
              <Icon name="filter" size={14} /> Add a filter
            </button>
            <Show when={hasViewFilters()}>
              <button type="button" class="db-btn is-ghost" onClick={() => ctl.editView((v) => delete v.filters)}>
                Clear filters
              </button>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );

  const onRootKey = (e: KeyboardEvent) => {
    if (historyKey(e, ctl.history, app)) return;
    if (e.key !== 'Escape' || !peek() || e.defaultPrevented || document.querySelector('.db-pop, .menu-layer .menu, .modal-layer')) return;
    e.preventDefault();
    closePeek();
  };

  const surface = (
    <div ref={root} class="bs-root db-root" classList={{ 'is-embed': props.embed, 'is-mobile-layout': app.workspace.isMobile() }} onKeyDown={onRootKey}>
      <Show
        when={!ctl.error()}
        fallback={
          <div class="db-state is-error" role="alert">
            <Icon name="triangle-alert" size={26} class="db-state-icon" />
            <div class="db-state-title">This database cannot be shown</div>
            <div class="db-state-text">{ctl.error()}</div>
            <Show when={ctl.currentPath()}>
              <div class="db-state-text db-code">{ctl.currentPath()}</div>
            </Show>
          </div>
        }
      >
        <DatabaseHeader
          app={app}
          ctl={ctl}
          embed={props.embed}
          fixedView={props.fixedView}
          hasFile={!!ctl.currentPath()}
          select={select}
          search={search}
          setSearch={setSearch}
          newPage={(where) => void newPage(undefined, where)}
          filterRequest={filterRequest}
          boardToolbar={setBoardToolbar}
        />
        <Show when={ctl.def().errors.length > 0}>
          <div class="db-banner" role="status" title={ctl.def().errors.join('\n')}>
            <Icon name="info" size={14} />
            <span>{ctl.def().errors[0]}</span>
            <Show when={ctl.def().errors.length > 1}>
              <span class="db-muted"> and {ctl.def().errors.length - 1} more</span>
            </Show>
          </div>
        </Show>
        <Show when={unsupported()}>
          <div class="db-banner" role="status">
            <Icon name="info" size={14} />
            <span>{unsupported()} views are not available here yet, so this view shows as a table.</span>
          </div>
        </Show>
        <Show
          when={shown()}
          fallback={
            <Show when={ctl.loading()} fallback={<div class="db-state"><div class="db-state-title">This database has no views</div></div>}>
              <div class="db-skeleton" aria-busy="true" aria-label="Loading">
                <For each={[0, 1, 2, 3, 4, 5]}>{() => <div class="db-skeleton-row"><span /><span /><span /></div>}</For>
              </div>
            </Show>
          }
        >
          {(result) => (
            <div class="db-content">
              <Switch>
                <Match when={layout() === 'table'}>
                  <TableLayout {...layoutProps(result())} />
                  <Show when={result().rows.length === 0}>
                    <EmptyState />
                  </Show>
                </Match>
                <Match when={layout() === 'calendar'}>
                  <Show when={ctl.viewIndex() + 1} keyed>
                    {(_view) => <CalendarLayout {...layoutProps(result())} emptyState={EmptyState} />}
                  </Show>
                </Match>
                <Match when={result().rows.length === 0 && layout() !== 'kanban'}>
                  <EmptyState />
                </Match>
                <Match when={layout() === 'cards'}>
                  <CardsLayout {...layoutProps(result())} />
                </Match>
                <Match when={layout() === 'list'}>
                  <ListLayout {...layoutProps(result())} />
                </Match>
                <Match when={layout() === 'kanban'}>
                  <Show when={ctl.viewIndex() + 1} keyed>
                    {(_view) => <BoardLayout {...layoutProps(result())} toolbar={boardToolbar} emptyState={EmptyState} />}
                  </Show>
                </Match>
              </Switch>
              <Show when={result().errors.length > 0 || result().rows.length < result().total || query()}>
                <div class="db-status">
                  <Show when={query()}>
                    <span>{result().rows.length} of {ctl.result()?.rows.length ?? 0} pages match</span>
                  </Show>
                  <Show when={!query() && result().rows.length < result().total}>
                    <span>Showing {result().rows.length} of {result().total} pages</span>
                  </Show>
                  <Show when={result().errors.filter((e) => !e.startsWith('filter "')).length > 0}>
                    <span class="db-status-error" title={result().errors.join('\n')}>
                      <Icon name="triangle-alert" size={12} /> {result().errors.filter((e) => !e.startsWith('filter "'))[0]}
                    </span>
                  </Show>
                </div>
              </Show>
            </div>
          )}
        </Show>
        <Show when={props.embed && peek()}>
          {(p) => <Peek app={app} ctl={ctl} path={p()} sourcePath={props.sourcePath} placement={placement().kind} mount={placement().mount} onClose={closePeek} />}
        </Show>
      </Show>
    </div>
  );
  if (props.embed) return surface;
  return (
    <div class="db-frame" classList={{ 'has-peek': !!peek() }}>
      {surface}
      <Show when={peek()}>
        {(p) => <Peek app={app} ctl={ctl} path={p()} sourcePath={props.sourcePath} placement="docked" onClose={closePeek} />}
      </Show>
    </div>
  );
}

/** The workspace view for `.base` files. Reads the path from the leaf, so a rename is followed. */
export function BaseView(props: ViewProps & { app: App }) {
  const path = () => props.leaf.viewState().file ?? '';
  const initial = props.leaf.viewState().state?.view;
  const ctl = createBaseController({
    app: props.app,
    path,
    thisPath: () => path(),
    initialView: typeof initial === 'string' ? initial : null,
  });
  return <BaseSurface app={props.app} ctl={ctl} sourcePath={path()} leaf={props.leaf} onViewChange={(name) => props.leaf.patchState({ view: name })} />;
}
