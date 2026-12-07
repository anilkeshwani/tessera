import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { Icon } from '@/ui/primitives';
import type { BaseController } from './controller';
import { compileExpression, type BaseDefinition, type Filter, type ViewDef } from './engine';
import { buildCondition, fromNode, mapAt, toNode, type FNode } from './engine/filterModel';
import { PropertyPicker } from './HeaderMenu';
import { categoryOf, ConditionEditor, describeCondition, FilterPanel, GroupPanel, opsFor, PropertiesPanel, SortPanel } from './panels';
import { PopItem, Popover } from './ui/Popover';
import { LAYOUTS, layoutOf } from './viewOptions';

export function uniqueViewName(def: BaseDefinition, base: string): string {
  const names = new Set(def.views.map((v) => v.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

const layoutIcon = (v: ViewDef) => LAYOUTS.find((l) => l.type === layoutOf(v))?.icon ?? 'table-2';

type Scope = 'view' | 'all';
type PanelId = 'sort' | 'group' | 'props' | 'filter-add' | 'filter-all' | 'filter-view' | 'search';

export interface HeaderProps {
  app: App;
  ctl: BaseController;
  embed?: boolean;
  fixedView?: boolean;
  /** Code blocks have no file, so no title. */
  hasFile: boolean;
  select: (i: number) => void;
  search: () => string;
  setSearch: (q: string) => void;
  newPage: (where: 'peek' | 'tab') => void;
  /** Request from a column menu to filter by a property; the header adds the rule and opens its editor. */
  filterRequest: () => { id: string; n: number } | null;
  boardToolbar: (element: HTMLElement) => void;
}

/** Title, view tabs, toolbar and the row of filter and sort pills. */
export function DatabaseHeader(props: HeaderProps) {
  const { app, ctl } = props;
  const [panel, setPanel] = createSignal<{ id: PanelId; el: HTMLElement } | null>(null);
  const [openPill, setOpenPill] = createSignal<{ scope: Scope; index: number } | null>(null);
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [dragTab, setDragTab] = createSignal<number | null>(null);
  const [tabCount, setTabCount] = createSignal(1);
  const [compactTools, setCompactTools] = createSignal(false);
  let bar!: HTMLDivElement;
  let switcher: HTMLDivElement | undefined;
  let tabs: HTMLDivElement | undefined;
  let searchButton: HTMLButtonElement | undefined;
  const views = () => ctl.def().views;
  const viewCount = createMemo(() => views().length);
  const view = () => ctl.view();
  const title = () => {
    const p = ctl.currentPath();
    return p ? basename(p).replace(/\.base$/i, '') : 'Database';
  };
  const toggle = (id: PanelId, e: MouseEvent) => setPanel(panel()?.id === id ? null : { id, el: e.currentTarget as HTMLElement });
  const measureTabs = () => {
    if (!switcher) return;
    const style = getComputedStyle(switcher);
    const tab = parseFloat(style.getPropertyValue('--db-tab-width'));
    const control = parseFloat(style.getPropertyValue('--db-view-control'));
    const gap = parseFloat(style.columnGap);
    const tools = parseFloat(style.getPropertyValue('--db-tools-expanded-width'));
    setCompactTools(bar.clientWidth < viewCount() * (tab + gap) + control + tools);
    const available = switcher.clientWidth - (ctl.writable() ? control + gap : 0);
    const allFit = viewCount() * (tab + gap) - gap <= available;
    setTabCount(Math.max(1, Math.floor((available - (allFit ? 0 : control + gap) + gap) / (tab + gap))));
  };
  onMount(() => {
    const observer = new ResizeObserver(() => {
      measureTabs();
    });
    observer.observe(bar);
    if (switcher) observer.observe(switcher);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => { viewCount(); measureTabs(); });
  const visibleTab = (i: number) => i === ctl.viewIndex() || i < tabCount() - (ctl.viewIndex() >= tabCount() ? 1 : 0);
  const viewMenu = (e: MouseEvent) => app.ui.menu(views().map((v, i) => ({
    label: v.name || v.type, icon: layoutIcon(v), checked: i === ctl.viewIndex(), onClick: () => props.select(i),
  })), e);

  // ---- views ----

  const addView = (type: string) => {
    const label = LAYOUTS.find((l) => l.type === type)?.label ?? 'Table';
    const order = view()?.order ?? ['file.name'];
    ctl.edit((d) => {
      const v: ViewDef = { type, name: uniqueViewName(d, label), order: [...order] };
      if (type === 'kanban' && view()?.groupBy) v.groupBy = { ...view()!.groupBy! };
      d.views.push(v);
    });
    props.select(views().length - 1);
  };
  const tabMenu = (i: number, ev: MouseEvent) => {
    const v = views()[i];
    if (!v || !ctl.writable()) return;
    app.ui.menu(
      [
        { label: 'Rename', icon: 'pencil', onClick: async () => {
          if (tabs && getComputedStyle(tabs).display !== 'none') return setRenaming(i);
          const name = await app.ui.prompt({ title: 'Rename view', value: v.name });
          if (name?.trim() && name.trim() !== v.name) ctl.edit((d) => (d.views[i].name = uniqueViewName(d, name.trim())));
        } },
        { label: 'Layout', icon: layoutIcon(v), submenu: LAYOUTS.map((l) => ({ label: l.label, icon: l.icon, checked: layoutOf(v) === l.type, onClick: () => ctl.edit((d) => (d.views[i].type = l.type)) })) },
        {
          label: 'Duplicate',
          icon: 'copy',
          onClick: () => {
            ctl.edit((d) => d.views.splice(i + 1, 0, { ...structuredClone(d.views[i]), name: uniqueViewName(d, `${v.name || 'View'} copy`) }));
            props.select(i + 1);
          },
        },
        { type: 'separator' },
        {
          label: 'Delete view',
          icon: 'trash-2',
          danger: true,
          disabled: views().length <= 1,
          onClick: async () => {
            if (!(await app.ui.confirm({ title: `Delete the view "${v.name}"?`, message: 'The pages stay; only this view goes away.', confirmLabel: 'Delete', danger: true }))) return;
            ctl.edit((d) => d.views.splice(i, 1));
            props.select(Math.max(0, Math.min(i, views().length - 1)));
          },
        },
      ],
      ev,
    );
  };
  const moveView = (from: number, to: number) => {
    if (from === to) return;
    const current = views()[ctl.viewIndex()]?.name;
    ctl.edit((d) => {
      const [m] = d.views.splice(from, 1);
      d.views.splice(to, 0, m);
    });
    const idx = views().findIndex((v) => v.name === current);
    if (idx >= 0) props.select(idx);
  };

  // ---- filters ----

  const rootOf = (scope: Scope): FNode => toNode(scope === 'view' ? view()?.filters : ctl.def().filters);
  const writeFilter = (scope: Scope, node: FNode) => {
    const f: Filter | undefined = fromNode(node);
    ctl.edit((d) => {
      const holder = scope === 'view' ? d.views[Math.min(ctl.viewIndex(), d.views.length - 1)] : d;
      if (!holder) return;
      if (f === undefined) delete holder.filters;
      else holder.filters = f;
    });
  };
  /** Pills shown for one scope: each top-level rule of an "all of" group, or one pill for anything more complex. */
  const pillsOf = (scope: Scope) => {
    const root = rootOf(scope);
    if (root.type !== 'group') return [];
    if (root.op !== 'and') return root.items.length ? [{ index: -1, expr: null as string | null, count: root.items.length }] : [];
    return root.items.map((it, index) => ({ index, expr: it.type === 'expr' ? it.expr : null, count: it.type === 'group' ? it.items.length : 1 }));
  };
  const addFilter = (id: string) => {
    const cat = categoryOf(app, ctl, id);
    const op = opsFor(cat)[cat === 'text' ? 2 : 0].op;
    const expr = buildCondition({ prop: id, op, value: cat === 'bool' ? 'true' : '', kind: cat === 'number' ? 'number' : cat === 'date' ? 'date' : cat === 'bool' ? 'bool' : 'text' });
    const root = rootOf('view');
    const next: FNode = root.type === 'group' && root.op === 'and' ? { ...root, items: [...root.items, { type: 'expr', expr }] } : { type: 'group', op: 'and', items: [root, { type: 'expr', expr }] };
    // An empty value still writes a valid rule, so the pill exists before the user types.
    writeFilter('view', next);
    setOpenPill({ scope: 'view', index: (next as Extract<FNode, { type: 'group' }>).items.length - 1 });
  };
  let lastRequest = 0;
  createEffect(() => {
    const r = props.filterRequest();
    if (r && r.n !== lastRequest) {
      lastRequest = r.n;
      queueMicrotask(() => addFilter(r.id));
    }
  });
  const errorFor = (expr: string | null): string | undefined => {
    if (!expr) return undefined;
    const c = compileExpression(expr).error;
    if (c) return c;
    const runtime = ctl.result()?.errors.find((e) => e.startsWith(`filter "${expr}"`));
    return runtime?.slice(`filter "${expr}": `.length);
  };

  const sorts = () => view()?.sort ?? [];
  const pills = () => [...pillsOf('all').map((p) => ({ ...p, scope: 'all' as Scope })), ...pillsOf('view').map((p) => ({ ...p, scope: 'view' as Scope }))];
  const hasPills = () => pills().length > 0 || sorts().length > 0;
  const filterCount = () => pills().reduce((n, p) => n + p.count, 0);

  const Pill = (p: { scope: Scope; index: number; expr: string | null; count: number }) => {
    let el!: HTMLButtonElement;
    const desc = () => (p.expr !== null ? describeCondition(ctl, app, p.expr) : { prop: 'Advanced filter', text: `${p.count} ${p.count === 1 ? 'rule' : 'rules'}` });
    const err = () => errorFor(p.expr);
    const isOpen = () => openPill()?.scope === p.scope && openPill()?.index === p.index;
    const remove = () => {
      setOpenPill(null);
      if (p.index < 0) return writeFilter(p.scope, { type: 'group', op: 'and', items: [] });
      writeFilter(p.scope, mapAt(rootOf(p.scope), [p.index], () => null));
    };
    return (
      <span class="db-pill-wrap">
        <button
          ref={el}
          type="button"
          class="db-pill"
          classList={{ 'is-error': !!err(), 'is-global': p.scope === 'all', 'is-open': isOpen() }}
          title={p.scope === 'all' ? 'Applies to every view' : undefined}
          aria-haspopup="dialog"
          aria-expanded={isOpen()}
          onClick={() => setOpenPill(isOpen() ? null : { scope: p.scope, index: p.index })}
        >
          <Icon name={err() ? 'triangle-alert' : p.scope === 'all' ? 'layers' : 'filter'} size={12} />
          <span class="db-pill-prop">{desc().prop}</span>
          <span class="db-pill-text">{desc().text}</span>
          <Icon name="chevron-down" size={12} class="db-pill-caret" />
        </button>
        <Show when={err()}>
          <span class="db-pill-error" role="alert" title={err()}>{err()}</span>
        </Show>
        <Show when={isOpen()}>
          <Popover anchor={el} onClose={() => setOpenPill(null)} label="Edit filter" class="db-filter-pop">
            <Show
              when={p.expr !== null}
              fallback={<FilterPanel app={app} ctl={ctl} scope={p.scope} />}
            >
              <div class="db-pop-caption">{p.scope === 'all' ? 'Filter for every view' : 'Filter for this view'}</div>
              <ConditionEditor
                app={app}
                ctl={ctl}
                expr={p.expr!}
                compact
                onChange={(expr) => writeFilter(p.scope, mapAt(rootOf(p.scope), [p.index], () => ({ type: 'expr', expr })))}
                onRemove={remove}
              />
            </Show>
          </Popover>
        </Show>
      </span>
    );
  };

  const ToolButton = (p: { id: PanelId; icon: string; label: string; count?: number; onClick?: (e: MouseEvent) => void }) => (
    <button
      type="button"
      class="db-tool"
      classList={{ 'is-active': !!p.count, 'is-open': panel()?.id === p.id, 'db-tool-secondary': p.id !== 'search' }}
      aria-label={p.label}
      title={p.label}
      aria-expanded={panel()?.id === p.id}
      onClick={(e) => (p.onClick ? p.onClick(e) : toggle(p.id, e))}
    >
      <Icon name={p.icon} size={15} />
      <span class="db-tool-label">{p.label}</span>
    </button>
  );

  const TitleBlock = (): JSX.Element => (
    <Show when={props.hasFile}>
      <div class="db-title-row" classList={{ 'is-embed': props.embed }}>
        <span class="db-title-glyph" aria-hidden="true">
          <Icon name="database" size={props.embed ? 15 : 22} strokeWidth={1.6} />
        </span>
        <Show
          when={!props.embed && ctl.writable()}
          fallback={
            <a
              class="db-title is-link"
              href="#"
              title="Open as a full page"
              onClick={(e) => {
                e.preventDefault();
                const p = ctl.currentPath();
                if (p) void app.workspace.openFile(p, { target: e.metaKey || e.ctrlKey ? 'tab' : 'current' });
              }}
            >
              {title()}
            </a>
          }
        >
          <input
            class="db-title"
            value={title()}
            aria-label="Database name"
            spellcheck={false}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                e.preventDefault();
                e.currentTarget.value = title();
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== title()) void ctl.rename(v);
              else e.currentTarget.value = title();
            }}
          />
        </Show>
      </div>
    </Show>
  );

  return (
    <header class="db-header" classList={{ 'is-embed': props.embed }}>
      <Show when={!props.embed}>
        <TitleBlock />
      </Show>
      <div ref={bar} class="db-bar" classList={{ 'has-compact-tools': compactTools() }}>
        <Show when={props.embed}>
          <TitleBlock />
        </Show>
        <Show when={!props.fixedView}>
          <div ref={switcher} class="db-view-switcher">
            <button type="button" class="db-tool db-view-switch" aria-label={`Switch view: ${view()?.name || 'Views'}`} aria-haspopup="menu"
              onClick={(e) => app.ui.menu([
                ...views().map((v, i) => ({ label: v.name || v.type, icon: layoutIcon(v), checked: i === ctl.viewIndex(), onClick: () => props.select(i) })),
                ...(ctl.writable() ? [
                  { type: 'separator' as const },
                  { label: 'View options', icon: 'settings-2', onClick: () => tabMenu(ctl.viewIndex(), e) },
                  { label: 'Add a view', icon: 'plus', submenu: LAYOUTS.map((l) => ({ label: l.label, icon: l.icon, onClick: () => addView(l.type) })) },
                ] : []),
              ], e)}>
              <Icon name={view() ? layoutIcon(view()!) : 'table-2'} size={14} />
              <span>{view()?.name || 'Views'}</span><Icon name="chevron-down" size={12} />
            </button>
            <div ref={tabs} class="db-tabs" role="tablist" aria-label="Views">
              <For each={views()}>
                {(v, i) => (
                  <Show when={visibleTab(i())}>
                    <Show
                      when={renaming() !== i()}
                      fallback={
                        <input
                          class="db-input db-tab-rename"
                          value={v.name}
                          aria-label="View name"
                          ref={(el) => queueMicrotask(() => {
                            el.focus();
                            el.select();
                          })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                            else if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenaming(null);
                            }
                          }}
                          onBlur={(e) => {
                            const name = e.currentTarget.value.trim();
                            setRenaming(null);
                            if (name && name !== v.name) ctl.edit((d) => (d.views[i()].name = uniqueViewName(d, name)));
                          }}
                        />
                      }
                    >
                      <button
                        type="button"
                        class="db-tab"
                        role="tab"
                        classList={{ 'is-active': ctl.viewIndex() === i(), 'is-drop': dragTab() !== null && dragTab() !== i() }}
                        aria-selected={ctl.viewIndex() === i()}
                        title={v.name || v.type}
                        onKeyDown={(e) => {
                          const next = e.key === 'ArrowRight' ? (i() + 1) % views().length : e.key === 'ArrowLeft' ? (i() + views().length - 1) % views().length : e.key === 'Home' ? 0 : e.key === 'End' ? views().length - 1 : null;
                          if (next === null) return;
                          e.preventDefault();
                          props.select(next);
                          queueMicrotask(() => switcher?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
                        }}
                        draggable={ctl.writable()}
                        onDragStart={(e) => {
                          setDragTab(i());
                          if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/x-tessera-view', String(i()));
                          }
                        }}
                        onDragEnd={() => setDragTab(null)}
                        onDragOver={(e) => dragTab() !== null && e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragTab();
                          setDragTab(null);
                          if (from !== null) moveView(from, i());
                        }}
                        onClick={(e) => (ctl.viewIndex() === i() ? tabMenu(i(), e) : props.select(i()))}
                        onDblClick={() => ctl.writable() && setRenaming(i())}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          tabMenu(i(), e);
                        }}
                      >
                        <Icon name={layoutIcon(v)} size={14} />
                        <span>{v.name || v.type}</span>
                      </button>
                    </Show>
                  </Show>
                )}
              </For>
            </div>
            <Show when={tabCount() < views().length}>
              <button type="button" class="db-tab db-tab-more" aria-label="More views" title="More views" aria-haspopup="menu" onClick={viewMenu}>
                <Icon name="chevron-down" />
              </button>
            </Show>
            <Show when={ctl.writable()}>
              <button
                type="button"
                class="db-tab db-tab-add"
                aria-haspopup="menu"
                aria-label="Add a view"
                title="Add a view"
                onClick={(e) => app.ui.menu(LAYOUTS.map((l) => ({ label: l.label, icon: l.icon, onClick: () => addView(l.type) })), e)}
              >
                <Icon name="plus" size={14} />
              </button>
            </Show>
          </div>
        </Show>
        <span class="db-spacer" />
        <Show when={ctl.writable() && view()}>
          <div class="db-toolbar" role="toolbar" aria-label="Database tools">
            <ToolButton id="filter-add" icon="filter" label="Filter" count={filterCount()} />
            <ToolButton id="sort" icon="arrow-up-down" label="Sort" count={sorts().length} />
            <Show when={layoutOf(view()) !== 'calendar'}>
              <ToolButton id="group" icon="layers" label="Group" count={view()?.groupBy ? 1 : 0} />
            </Show>
            <ToolButton id="props" icon="sliders-horizontal" label="Properties" />
            <button ref={searchButton} type="button" class="db-tool" classList={{ 'is-active': !!props.search() }} aria-label="Search" title="Search" aria-haspopup="dialog" aria-expanded={panel()?.id === 'search'} onClick={(e) => toggle('search', e)}>
              <Icon name="search" size={15} />
            </button>
            <Show when={panel()?.id === 'search'}>
              <Popover anchor={searchButton!} onClose={() => setPanel(null)} onEscape={() => props.setSearch('')} label="Search this database" placement="bottom-end" class="db-search-pop">
              <label class="db-search">
                <Icon name="search" size={14} />
                <input
                  type="search"
                  placeholder="Search"
                  aria-label="Search this database"
                  value={props.search()}
                  onInput={(e) => props.setSearch(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      props.setSearch('');
                      setPanel(null);
                    }
                  }}
                />
              </label>
              </Popover>
            </Show>
            <Show when={layoutOf(view()) === 'kanban'}><div class="db-board-toolbar" ref={props.boardToolbar} /></Show>
            <div class="db-new-split">
              <button type="button" class="db-new-main" aria-label="New page" onClick={() => props.newPage('peek')}>
                <Icon name="plus" size={14} strokeWidth={2.25} />
                <span>New</span>
              </button>
              <button
                type="button"
                class="db-new-more"
                aria-label="More database actions"
                aria-haspopup="menu"
                onClick={(e) => {
                  const el = e.currentTarget;
                  app.ui.menu(
                    [
                      ...([
                        ['filter-add', 'Filter', 'filter'], ['sort', 'Sort', 'arrow-up-down'],
                        ['group', 'Group', 'layers'], ['props', 'Properties', 'sliders-horizontal'],
                      ] as const).filter(([id]) => id !== 'group' || layoutOf(view()) !== 'calendar')
                        .map(([id, label, icon]) => ({ label, icon, onClick: () => setPanel({ id, el }) })),
                      { type: 'separator' },
                      { label: 'Undo cell edit', icon: 'undo-2', onClick: () => void ctl.history.undo() },
                      { label: 'Redo cell edit', icon: 'redo-2', onClick: () => void ctl.history.redo() },
                      { type: 'separator' },
                      { label: 'New page', icon: 'file-plus', onClick: () => props.newPage('peek') },
                      { label: 'New page in a new tab', icon: 'external-link', onClick: () => props.newPage('tab') },
                      { type: 'separator' },
                      ...LAYOUTS.map((l) => ({ label: `New ${l.label.toLowerCase()} view`, icon: l.icon, onClick: () => addView(l.type) })),
                    ],
                    e,
                  );
                }}
              >
                <Icon name="chevron-down" size={13} />
              </button>
            </div>
          </div>
        </Show>
      </div>
      <Show when={hasPills()}>
        <div class="db-pills" role="group" aria-label="Active filters and sorts">
          <For each={sorts()}>
            {(s, i) => (
              <span class="db-pill-wrap">
                <button type="button" class="db-pill is-sort" onClick={(e) => toggle('sort', e)}>
                  <Icon name={s.direction === 'DESC' ? 'arrow-down' : 'arrow-up'} size={12} />
                  <span class="db-pill-prop">{ctl.result()?.columns.find((c) => c.id === s.property)?.label ?? s.property.replace(/^note\./, '')}</span>
                  <span
                    class="db-pill-x"
                    role="button"
                    tabIndex={0}
                    aria-label="Remove sort"
                    onClick={(e) => {
                      e.stopPropagation();
                      ctl.editView((v) => {
                        const next = (v.sort ?? []).filter((_, j) => j !== i());
                        if (next.length) v.sort = next;
                        else delete v.sort;
                      });
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLElement).click()}
                  >
                    <Icon name="x" size={11} />
                  </span>
                </button>
              </span>
            )}
          </For>
          <Show when={sorts().length && pills().length}>
            <span class="db-pills-sep" />
          </Show>
          <For each={pills()}>{(p) => <Pill {...p} />}</For>
          <Show when={ctl.writable()}>
            <button type="button" class="db-pill is-add" onClick={(e) => toggle('filter-add', e)}>
              <Icon name="plus" size={12} />
              <span>Add filter</span>
            </button>
          </Show>
        </div>
      </Show>

      <Show when={panel()}>
        {(p) => (
          <>
            <Show when={p().id === 'filter-add'}>
              <PropertyPicker
                app={app}
                ctl={ctl}
                anchor={p().el}
                title="Filter by"
                allowNew={false}
                exclude={[]}
                onPick={(id) => addFilter(id)}
                onClose={() => setPanel(null)}
                footer={
                  <PopItem
                    icon={<Icon name="code" size={15} />}
                    label="Advanced filter"
                    hint="Expressions"
                    onSelect={() => {
                      const el = p().el;
                      setPanel(null);
                      queueMicrotask(() => setPanel({ id: 'filter-view', el }));
                    }}
                  />
                }
              />
            </Show>
            <Show when={p().id === 'filter-view' || p().id === 'filter-all'}>
              <Popover anchor={p().el} onClose={() => setPanel(null)} label="Advanced filter" class="db-filter-pop is-wide">
                <FilterPanel app={app} ctl={ctl} scope={p().id === 'filter-all' ? 'all' : 'view'} />
              </Popover>
            </Show>
            <Show when={p().id === 'sort'}>
              <Popover anchor={p().el} onClose={() => setPanel(null)} label="Sort" class="db-sort-pop">
                <SortPanel ctl={ctl} />
              </Popover>
            </Show>
            <Show when={p().id === 'group'}>
              <Popover anchor={p().el} onClose={() => setPanel(null)} label="Group" placement="bottom-end" class="db-group-pop">
                <GroupPanel ctl={ctl} />
              </Popover>
            </Show>
            <Show when={p().id === 'props'}>
              <Popover anchor={p().el} onClose={() => setPanel(null)} label="Properties" placement="bottom-end" class="db-props-pop">
                <PropertiesPanel app={app} ctl={ctl} />
              </Popover>
            </Show>
          </>
        )}
      </Show>
    </header>
  );
}
