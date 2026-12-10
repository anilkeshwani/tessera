import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { BoardCardValue, boardTitle } from './BoardCard';
import type { CalendarDate, CalendarEntry as Entry } from './calendarEntries';
import type { DateEdit } from './calendarEdits';
import { CellEditor } from './editors';
import type { ResultRow, Value } from './engine';
import type { ColumnInfo, LayoutProps } from './layout';
import { openRow, rowOpenMenu, rowOpenTarget } from './rowOpen';

export type CalendarField = ColumnInfo & { value: (row: ResultRow) => Value };

export interface CalendarEntryActions {
  layout: LayoutProps;
  fields: () => CalendarField[];
  color: (row: ResultRow) => { chip?: string; glaze?: number };
  time: (date: Date | number) => string;
  hour: (hour: number) => string;
  dateLabel: (date: CalendarDate) => string;
  dateColumn: (edge: 'start' | 'end') => CalendarField | undefined;
  allowed: (entry: Entry<ResultRow>, action: DateEdit) => boolean;
  pointer: (event: PointerEvent, element: HTMLElement, entry: Entry<ResultRow>, action: DateEdit, day: number | undefined) => void;
  focusDay: (day: number) => void;
}

export function CalendarEntry(p: {
  actions: CalendarEntryActions;
  entry: Entry<ResultRow>;
  day?: number;
  time?: boolean;
  month?: boolean;
  agenda?: boolean;
  overlap?: boolean;
  startEdge?: boolean;
  endEdge?: boolean;
  vertical?: boolean;
  continued?: boolean;
  endsLater?: boolean;
  style?: JSX.CSSProperties;
}) {
  const a = p.actions;
  const { app, ctl, peek } = a.layout;
  const row = () => p.entry.row;
  const name = () => boardTitle(a.layout, row());
  const color = createMemo(() => a.color(row()));
  const time = () => p.time && p.entry.start?.time && (p.day === undefined || p.entry.start.day === p.day) ? a.time(p.entry.start.time) : '';
  const span = () => p.agenda && p.entry.start && p.day !== undefined && p.entry.last > p.entry.start.day
    ? `Day ${p.day - p.entry.start.day + 1} of ${p.entry.last - p.entry.start.day + 1}` : '';
  const description = () => {
    const { start, end } = p.entry;
    if (!start) return name();
    return `${name()} · ${a.dateLabel(start)}${end ? ' to ' + a.dateLabel(end) : ''}`;
  };
  const [edit, setEdit] = createSignal<{ edge: 'start' | 'end'; anchor: HTMLElement }>();
  const open = (e: MouseEvent | KeyboardEvent) => openRow(app, row().path, rowOpenTarget(e), peek);
  const menu = (at: MouseEvent | { x: number; y: number }) => app.ui.menu(rowOpenMenu(app, row().path, peek), at);
  const grip = (edge: 'start' | 'end') => (
    <Show when={a.allowed(p.entry, edge)}>
      <button type="button" class={`db-cal-grip is-${edge}`} aria-label={`Edit ${edge} date for ${name()}`}
        onPointerDown={(e) => { e.stopPropagation(); a.pointer(e, e.currentTarget.parentElement!, p.entry, edge, p.day); }}
        onClick={(e) => { e.stopPropagation(); setEdit({ edge, anchor: e.currentTarget }); }}>
        <span />
      </button>
    </Show>
  );

  return (
    <article class="db-cal-entry" data-calendar-entry={row().path} data-calendar-entry-day={p.day}
      data-chip={color().chip} data-glaze={color().glaze} style={p.style}
      classList={{
        'is-peeked': a.layout.peeked?.() === row().path,
        'is-readonly': !a.allowed(p.entry, 'move'),
        'is-timed': p.vertical,
        'is-month': p.month,
        'is-narrow-month': p.month && !p.time,
        'is-agenda': p.agenda,
        'is-overlapping': p.overlap,
        'is-continued': p.continued,
        'ends-later': p.endsLater,
        'has-start': p.startEdge && a.allowed(p.entry, 'start'),
        'has-end': p.endEdge && a.allowed(p.entry, 'end'),
      }}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if ((e.target as Element).closest('a, .db-cal-grip')) return;
        a.pointer(e, e.currentTarget, p.entry, 'move', p.day);
      }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); menu(e); }}
      onKeyDown={(e) => {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          menu({ x: r.left, y: r.bottom });
        }
      }}>
      <button type="button" class="db-cal-entry-title" data-hover-link={'/' + row().path}
        aria-label={name()} title={description()}
        onFocus={() => { if (p.day !== undefined) a.focusDay(p.day); }}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            open(e);
          }
        }}>
        <Show when={p.agenda} fallback={
          <>
            <Show when={time()}><span class="db-cal-entry-time">{time()}</span></Show>
            <span class="db-cal-entry-name">{name()}</span>
          </>
        }>
          <span class="db-cal-agenda-time">{p.entry.start?.time ? time() || 'Continues' : 'All day'}</span>
          <span class="db-cal-agenda-dot" aria-hidden="true" />
          <span class="db-cal-entry-name">{name()}</span>
          <Show when={span()}><span class="db-cal-agenda-span">{span()}</span></Show>
        </Show>
      </button>
      <Show when={a.fields().length}>
        <div class="db-cal-entry-fields">
          <For each={a.fields()}>{(info) => {
            const value = createMemo(() => info.value(row()));
            return <Show when={value() !== null && value() !== ''}>
              <span class="db-cal-entry-field" title={info.col.label}>
                <BoardCardValue layout={a.layout} row={row()} info={info} value={value()} />
              </span>
            </Show>;
          }}</For>
        </div>
      </Show>
      <Show when={p.startEdge}>{grip('start')}</Show>
      <Show when={p.endEdge}>{grip('end')}</Show>
      <Show when={edit()} keyed>{(current) => {
        const { edge, anchor } = current;
        const field = a.dateColumn(edge);
        if (!field) return null;
        // A save resolves after its write, by which time the other date's editor may be open.
        return <CellEditor app={app} ctl={ctl} row={row()} column={field.col}
          type={field.type === 'datetime' ? 'datetime' : 'date'} anchor={anchor}
          onDone={() => { if (edit() !== current) return; setEdit(undefined); anchor.focus({ preventScroll: true }); }} />;
      }}</Show>
    </article>
  );
}
