import { createMemo, createSignal, For, Match, onCleanup, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import { fold } from '@/core/search/fold';
import type { ViewProps } from '@/ui/api';
import { Icon } from '@/ui/primitives';
import './bases.css';
import { BoardLayout } from './BoardLayout';
import { CardsLayout } from './CardsLayout';
import { createBaseController, type BaseController } from './controller';
import { toStr, type EvalResult, type ResultRow } from './engine';
import { DatabaseHeader } from './Header';
import type { LayoutProps } from './layout';
import { ListLayout } from './ListLayout';
import { Peek } from './Peek';
import { TableLayout } from './TableLayout';
import { layoutOf } from './viewOptions';

export interface BaseSurfaceProps {
  app: App;
  ctl: BaseController;
  sourcePath: string;
  embed?: boolean;
  /** Hide the view tabs, because the embed names one view. */
  fixedView?: boolean;
  onViewChange?: (name: string) => void;
}

const SUPPORTED = ['table', 'cards', 'list', 'kanban'];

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
  const [peek, setPeek] = createSignal<string | null>(null);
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
    return t && !SUPPORTED.includes(t) ? t : null;
  };
  const shown = createMemo(() => {
    const r = ctl.result();
    return r ? searchResult(r, query()) : null;
  });
  const hasViewFilters = () => ctl.view()?.filters !== undefined;

  const newPage = async (extra?: Record<string, unknown>, where: 'peek' | 'tab' = 'peek') => {
    const path = await ctl.createNote(extra);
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
    newPage: (extra) => void newPage(extra),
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
        <div class="db-state-title">{hasViewFilters() ? 'No pages match the filters of this view' : 'No pages yet'}</div>
        <div class="db-state-text">
          {hasViewFilters() ? 'Change a filter, or add a page that fits them.' : 'Pages are notes whose properties fill the columns. Add one, or narrow which notes appear with a filter.'}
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

  return (
    <div class="bs-root db-root" classList={{ 'is-embed': props.embed, 'is-mobile-layout': app.workspace.isMobile() }}>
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
                  <BoardLayout {...layoutProps(result())} />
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
        <Show when={peek()}>
          {(p) => <Peek app={app} ctl={ctl} path={p()} sourcePath={props.sourcePath} onClose={() => setPeek(null)} />}
        </Show>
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
  return <BaseSurface app={props.app} ctl={ctl} sourcePath={path()} onViewChange={(name) => props.leaf.patchState({ view: name })} />;
}
