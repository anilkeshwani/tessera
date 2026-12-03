import { createMemo, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { Icon, VirtualList } from '@/ui/primitives';
import { CellValue, FileNameCell } from './cell';
import type { BaseController } from './controller';
import { BUILTIN_SUMMARIES, toStr, type Column, type EvalResult, type ResultGroup, type ResultRow, type SummaryResult } from './engine';
import { CellEditor, isEditable, rawValue, writeProperty } from './editors';

const ROW_HEIGHTS: Record<string, number> = { short: 28, medium: 36, tall: 52, 'extra tall': 72 };
const DEFAULT_WIDTH = 160;
const FIRST_WIDTH = 240;

type Item = { kind: 'group'; group: ResultGroup; collapsed: boolean } | { kind: 'row'; row: ResultRow };

export interface LayoutProps {
  app: App;
  ctl: BaseController;
  result: EvalResult;
  sourcePath: string;
  embed?: boolean;
}

export function summaryText(s: SummaryResult | undefined): string {
  if (!s || s.value === null) return '';
  return typeof s.value === 'number' ? String(Math.round(s.value * 1000) / 1000) : toStr(s.value);
}

export function TableLayout(props: LayoutProps) {
  const [editing, setEditing] = createSignal<{ path: string; col: string } | null>(null);
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
  const [dragWidth, setDragWidth] = createSignal<{ id: string; w: number } | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);

  const view = () => props.ctl.view();
  const rowHeight = () => {
    const h = view()?.rowHeight;
    return typeof h === 'number' ? h : (ROW_HEIGHTS[String(h)] ?? ROW_HEIGHTS.medium);
  };
  const columns = () => props.result.columns;
  const widths = createMemo(() => {
    const sizes = (view()?.columnSize ?? {}) as Record<string, number>;
    const drag = dragWidth();
    return columns().map((c, i) => (drag?.id === c.id ? drag.w : (sizes[c.id] ?? (i === 0 ? FIRST_WIDTH : DEFAULT_WIDTH))));
  });
  const template = () => widths().map((w) => `${w}px`).join(' ');
  const totalWidth = () => widths().reduce((a, b) => a + b, 0);

  const items = createMemo<Item[]>(() => {
    const r = props.result;
    if (!r.groups) return r.rows.map((row) => ({ kind: 'row', row }));
    const out: Item[] = [];
    const closed = collapsed();
    for (const g of r.groups) {
      const isClosed = closed.has(g.label);
      out.push({ kind: 'group', group: g, collapsed: isClosed });
      if (!isClosed) for (const row of g.rows) out.push({ kind: 'row', row });
    }
    return out;
  });

  const hasSummaries = () => props.result.summaries.some((s) => s !== undefined);
  const sortRule = () => view()?.sort?.[0];

  const order = (): string[] => columns().map((c) => c.id);
  const setSort = (id: string, direction: 'ASC' | 'DESC') => props.ctl.editView((v) => (v.sort = [{ property: id, direction }]));
  const moveColumn = (id: string, before: string | null) => {
    const ids = order().filter((x) => x !== id);
    const at = before === null ? ids.length : ids.indexOf(before);
    ids.splice(at < 0 ? ids.length : at, 0, id);
    props.ctl.editView((v) => (v.order = ids));
  };

  const headerMenu = (col: Column, ev: MouseEvent) => {
    const ids = order();
    const i = ids.indexOf(col.id);
    const customs = Object.keys(props.ctl.def().summaries);
    const summaryItems: MenuItem[] = [
      { label: 'None', checked: !col.summary, onClick: () => props.ctl.editView((v) => { if (v.summaries) delete v.summaries[col.id]; }) },
      ...[...BUILTIN_SUMMARIES, ...customs].map((name) => ({
        label: name,
        checked: col.summary === name,
        onClick: () => props.ctl.editView((v) => ((v.summaries ??= {})[col.id] = name)),
      })),
    ];
    props.app.ui.menu(
      [
        { label: 'Sort ascending', icon: 'sort-asc', onClick: () => setSort(col.id, 'ASC') },
        { label: 'Sort descending', icon: 'sort-desc', onClick: () => setSort(col.id, 'DESC') },
        { type: 'separator' },
        { label: 'Group by this property', icon: 'layers', onClick: () => props.ctl.editView((v) => (v.groupBy = { property: col.id, direction: 'ASC' })) },
        { label: 'Summary', icon: 'sliders-horizontal', submenu: summaryItems },
        { type: 'separator' },
        { label: 'Move left', icon: 'arrow-left', disabled: i <= 0, onClick: () => moveColumn(col.id, ids[i - 1]) },
        { label: 'Move right', icon: 'arrow-right', disabled: i >= ids.length - 1, onClick: () => moveColumn(col.id, ids[i + 2] ?? null) },
        { label: 'Hide property', icon: 'eye-off', onClick: () => props.ctl.editView((v) => (v.order = ids.filter((x) => x !== col.id))) },
      ],
      ev,
    );
  };

  const startResize = (col: Column, idx: number, ev: PointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const target = ev.currentTarget as HTMLElement;
    target.setPointerCapture(ev.pointerId);
    const startX = ev.clientX;
    const startW = widths()[idx];
    const move = (e: PointerEvent) => setDragWidth({ id: col.id, w: Math.max(60, Math.round(startW + e.clientX - startX)) });
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      const w = dragWidth();
      setDragWidth(null);
      if (w) props.ctl.editView((v) => (v.columnSize = { ...((v.columnSize as Record<string, number>) ?? {}), [col.id]: w.w }));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const toggleCheck = (row: ResultRow, col: Column, next: boolean) => void writeProperty(props.app, row.path, col.name, next);

  const renderCell = (row: ResultRow, col: Column, idx: number) => {
    const isEditing = () => editing()?.path === row.path && editing()?.col === col.id;
    const editable = isEditable(col, row);
    const value = () => row.cells[idx];
    return (
      <div
        class="bs-cell"
        classList={{ 'is-editing': isEditing(), 'is-editable': editable, 'is-first': idx === 0 }}
        role="gridcell"
        tabIndex={0}
        onDblClick={() => editable && col.id !== 'file.name' && setEditing({ path: row.path, col: col.id })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && editable && !isEditing()) {
            e.preventDefault();
            setEditing({ path: row.path, col: col.id });
          }
        }}
      >
        <Show
          when={!isEditing()}
          fallback={<CellEditor app={props.app} ctl={props.ctl} row={row} column={col} onDone={() => setEditing(null)} />}
        >
          <Show
            when={col.id !== 'file.name'}
            fallback={<FileNameCell file={row.file} app={props.app} />}
          >
            <Show
              when={editable && typeof rawValue(row, col.name) === 'boolean'}
              fallback={<CellValue value={value()} app={props.app} sourcePath={props.sourcePath} columnId={col.id} />}
            >
              <input type="checkbox" class="bs-check" checked={rawValue(row, col.name) === true} onChange={(e) => toggleCheck(row, col, e.currentTarget.checked)} />
            </Show>
          </Show>
        </Show>
      </div>
    );
  };

  const summaryCells = (summaries: (SummaryResult | undefined)[]) => (
    <For each={columns()}>
      {(col, i) => (
        <div class="bs-cell bs-summary-cell" classList={{ 'is-first': i() === 0 }} title={summaries[i()]?.name}>
          <Show when={summaries[i()]}>
            <span class="bs-summary-name">{summaries[i()]!.name}</span> {summaryText(summaries[i()])}
          </Show>
        </div>
      )}
    </For>
  );

  return (
    <div
      class="bs-table-scroll"
      classList={{ 'is-embed': props.embed }}
      onScroll={(e) => e.currentTarget.style.setProperty('--bs-sx', `${e.currentTarget.scrollLeft}px`)}
    >
      <div class="bs-table" role="grid" style={{ 'min-width': `${totalWidth()}px` }}>
        <div class="bs-row bs-header" role="row" style={{ 'grid-template-columns': template(), height: '34px' }}>
          <For each={columns()}>
            {(col, i) => (
              <div
                class="bs-cell bs-head-cell"
                classList={{ 'is-first': i() === 0, 'is-drop': dropTarget() === col.id }}
                role="columnheader"
                draggable={true}
                onDragStart={(e) => e.dataTransfer?.setData('text/bases-column', col.id)}
                onDragOver={(e) => {
                  if (e.dataTransfer?.types.includes('text/bases-column')) {
                    e.preventDefault();
                    setDropTarget(col.id);
                  }
                }}
                onDragLeave={() => setDropTarget(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDropTarget(null);
                  const id = e.dataTransfer?.getData('text/bases-column');
                  if (id && id !== col.id) moveColumn(id, col.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  headerMenu(col, e);
                }}
              >
                <button
                  type="button"
                  class="bs-head-label"
                  title={`Sort by ${col.label}`}
                  onClick={() => setSort(col.id, sortRule()?.property === col.id && sortRule()?.direction === 'ASC' ? 'DESC' : 'ASC')}
                >
                  <span class="bs-head-text">{col.label}</span>
                  <Show when={sortRule()?.property === col.id}>
                    <Icon name={sortRule()?.direction === 'DESC' ? 'arrow-down' : 'arrow-up'} size={12} />
                  </Show>
                </button>
                <button type="button" class="bs-head-menu" aria-label={`${col.label} options`} onClick={(e) => headerMenu(col, e)}>
                  <Icon name="chevron-down" size={12} />
                </button>
                <div class="bs-resize" onPointerDown={(e) => startResize(col, i(), e)} onDblClick={() => props.ctl.editView((v) => { if (v.columnSize) delete (v.columnSize as Record<string, number>)[col.id]; })} />
              </div>
            )}
          </For>
        </div>
        <Show when={items().length > 0} fallback={<div class="bs-empty">No results</div>}>
          <div class="bs-body-wrap" style={{ height: props.embed ? `${Math.min(items().length * rowHeight(), 420)}px` : undefined }}>
          <VirtualList<Item> items={items()} rowHeight={rowHeight()} class="bs-body" overscan={10}>
            {(item) =>
              item.kind === 'group' ? (
                <div class="bs-row bs-group-row" role="row" style={{ 'grid-template-columns': template() }}>
                  <div class="bs-cell bs-group-cell is-first">
                    <button
                      type="button"
                      class="bs-group-toggle"
                      onClick={() =>
                        setCollapsed((s) => {
                          const n = new Set(s);
                          if (n.has(item.group.label)) n.delete(item.group.label);
                          else n.add(item.group.label);
                          return n;
                        })
                      }
                    >
                      <Icon name={item.collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
                      <span class="bs-group-label">{item.group.label}</span>
                      <span class="bs-group-count">{item.group.rows.length}</span>
                    </button>
                  </div>
                  <For each={columns().slice(1)}>
                    {(col, i) => (
                      <div class="bs-cell bs-summary-cell" title={item.group.summaries[i() + 1]?.name}>
                        <Show when={item.group.summaries[i() + 1]}>
                          <span class="bs-summary-name">{item.group.summaries[i() + 1]!.name}</span> {summaryText(item.group.summaries[i() + 1])}
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              ) : (
                <div class="bs-row" role="row" style={{ 'grid-template-columns': template() }}>
                  <For each={columns()}>{(col, i) => renderCell(item.row, col, i())}</For>
                </div>
              )
            }
          </VirtualList>
          </div>
        </Show>
        <Show when={hasSummaries()}>
          <div class="bs-row bs-footer" role="row" style={{ 'grid-template-columns': template(), height: '34px' }}>
            {summaryCells(props.result.summaries)}
          </div>
        </Show>
      </div>
    </div>
  );
}
