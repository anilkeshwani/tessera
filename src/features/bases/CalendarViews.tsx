import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Accessor, type JSX } from 'solid-js';
import { monthOf, monthWeeks, type Names } from '@/features/panes/calendar/calendarModel';
import { dayKey, startOfWeek, weekday, weekNumber, type WeekSystem } from '@/features/workflow/periodic/periodDates';
import { CalendarEntry, type CalendarEntryActions } from './CalendarEntry';
import { minutesOf, timedBlocks, weekBars, type CalendarEntry as IndexedEntry, type CalendarIndex, type CalendarMode } from './calendarEntries';
import type { ResultRow } from './engine';
import { keyedList } from './keyed';

export type Entry = IndexedEntry<ResultRow>;

// Entries are keyed by note path: a re-evaluation builds new entry objects, and remounting them
// would close a date editor or drop focus on an entry whose note only changed.
const entryKey = (item: { entry: Entry }) => item.entry.row.path;

/** Renders the entry in one place of a list, and remounts it only when another note takes that place. */
function EntryAt(p: { entry: () => Entry | undefined; children: (entry: Accessor<Entry>) => JSX.Element }) {
  return (
    <Show when={p.entry()?.row.path} keyed>{(path) => {
      let last = p.entry()!;
      return p.children(() => {
        const entry = p.entry();
        if (entry?.row.path === path) last = entry;
        return last;
      });
    }}</Show>
  );
}

export interface CalendarViewProps {
  mode: CalendarMode;
  anchor: number;
  today: number;
  clock: Accessor<Date>;
  weekSystem: WeekSystem;
  weekNumbers: boolean;
  names: Names;
  included: (day: number) => boolean;
  focused: Accessor<number>;
  focusRequest: Accessor<{ day: number } | undefined>;
  entries: (day: number) => Entry[];
  compare: CalendarIndex<ResultRow>['compare'];
  create: (day: number, minute?: number) => void;
  more: (day: number, anchor: HTMLElement) => void;
  actions: CalendarEntryActions;
}

function createViewport() {
  let el!: HTMLElement;
  let frame = 0;
  const [box, setBox] = createSignal({ top: 0, height: 0, width: 0 });
  const [unit, setUnit] = createSignal(8);
  const read = () => {
    const { scrollTop: top, clientHeight: height, clientWidth: width } = el;
    const current = box();
    if (current.top !== top || current.height !== height || current.width !== width) setBox({ top, height, width });
  };
  const scroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; read(); });
  };
  onMount(() => {
    const ro = new ResizeObserver(() => read());
    ro.observe(el);
    setUnit(parseFloat(getComputedStyle(el).getPropertyValue('--space-2')));
    read();
    onCleanup(() => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    });
  });
  const reveal = (top: number, height: number) => {
    if (!el) return;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + height > el.scrollTop + el.clientHeight) el.scrollTop = top + height - el.clientHeight;
    read();
  };
  return { ref: (node: HTMLElement) => { el = node; }, el: () => el, box, unit, scroll, read, reveal };
}

function useDayFocus(
  request: CalendarViewProps['focusRequest'], getRoot: () => HTMLElement, reveal?: (day: number) => void,
) {
  let previous: ReturnType<typeof request>;
  createEffect(() => {
    const next = request();
    if (!next || next === previous) return;
    previous = next;
    let disposed = false;
    onCleanup(() => { disposed = true; });
    queueMicrotask(() => {
      if (disposed) return;
      reveal?.(next.day);
      getRoot()?.querySelector<HTMLElement>(`[data-calendar-focus="${next.day}"]`)?.focus({ preventScroll: true });
    });
  });
}

function DayButton(p: { view: CalendarViewProps; day: number; label?: string }) {
  const v = p.view;
  return (
    <button type="button" class="db-cal-day-button" data-calendar-focus={p.day}
      tabIndex={v.focused() === p.day ? 0 : -1} aria-label={v.names.dayLong(p.day)}
      aria-current={v.today === p.day ? 'date' : undefined}
      onClick={() => v.actions.focusDay(p.day)}
      onFocus={() => v.actions.focusDay(p.day)}
      onDblClick={(e) => { e.stopPropagation(); v.create(p.day); }}>
      {p.label ?? v.names.dayNumber(p.day)}
    </button>
  );
}

function More(p: { view: CalendarViewProps; day: number; count: number }) {
  return (
    <Show when={p.count > 0}>
      <button type="button" class="db-cal-more" aria-haspopup="dialog" aria-label={`${p.count} more on ${p.view.names.dayLong(p.day)}`}
        onClick={(e) => p.view.more(p.day, e.currentTarget)}>+{p.view.names.number(p.count)} more</button>
    </Show>
  );
}

function CalendarBars(p: { view: CalendarViewProps; days: number[]; lists: Entry[][]; firstTrack: number; lanes: number; month?: boolean; cellWidth?: number; unit?: number }) {
  const positions = createMemo(() => weekBars(p.days, p.lists, p.lanes, p.view.compare));
  const bars = keyedList(() => positions().bars, entryKey);
  return (
    <>
      <For each={bars()}>{({ item: bar }) => {
        const entry = () => bar().entry;
        const continued = () => entry().start!.day < p.days[bar().first];
        const endsLater = () => entry().last > p.days[bar().last];
        return <CalendarEntry actions={p.view.actions} entry={entry()} day={p.days[bar().first]}
          month={p.month} time={p.month && (p.cellWidth ?? 0) * (bar().last - bar().first + 1) >= (p.unit ?? 8) * 15} continued={continued()} endsLater={endsLater()}
          startEdge={!continued() && entry().last > entry().start!.day} endEdge={!endsLater() && entry().last > entry().start!.day}
          style={{ 'grid-column': `${p.firstTrack + bar().first} / ${p.firstTrack + bar().last + 1}`, 'grid-row': p.month ? bar().lane + 2 : bar().lane + 1 }} />;
      }}</For>
      <For each={p.days}>{(day, i) => (
        <div class="db-cal-overflow" style={{ 'grid-column': p.firstTrack + i(), 'grid-row': p.lanes + (p.month ? 2 : 1) }}>
          <More view={p.view} day={day} count={positions().hidden[i()]} />
        </div>
      )}</For>
    </>
  );
}

export function CalendarMonth(v: CalendarViewProps) {
  const viewport = createViewport();
  const month = createMemo(() => monthOf(v.anchor));
  const weeks = createMemo(() => monthWeeks(month(), v.weekSystem).filter((week) => week.days.some((day) => day.inMonth)));
  const mobile = v.actions.layout.app.workspace.isMobile;
  const rowHeight = () => Math.max(viewport.unit() * (mobile() ? 15 : 7), Math.floor(viewport.box().height / weeks().length));
  const lanes = () => mobile() ? 1 : Math.max(1, Math.min(3, Math.floor((rowHeight() / viewport.unit() - 4.5) / 2.25)));
  const visible = createMemo(() => {
    const start = Math.floor(viewport.box().top / rowHeight());
    const end = Math.ceil((viewport.box().top + viewport.box().height) / rowHeight());
    return weeks().slice(Math.max(0, start - 1), Math.max(1, end + 1));
  });
  const headings = createMemo(() => weeks()[0].days.filter(({ day }) => v.included(day)));
  const cellWidth = createMemo(() => (viewport.box().width - (v.weekNumbers ? viewport.unit() * 3 : 0)) / headings().length);
  useDayFocus(v.focusRequest, viewport.el, (day) => {
    const i = Math.floor((day - weeks()[0].start) / 7);
    if (i >= 0 && i < weeks().length) viewport.reveal(i * rowHeight(), rowHeight());
  });
  createEffect(() => {
    weeks();
    const el = viewport.el();
    if (el) { el.scrollTop = 0; viewport.read(); }
  });
  return (
    <div class="db-cal-month" style={{ '--cal-days': headings().length, '--cal-month-lanes': lanes(), '--cal-week-gutter': v.weekNumbers ? 'var(--space-6)' : '0px' }}>
      <div class="db-cal-weekdays db-cal-month-grid">
        <Show when={v.weekNumbers}><span class="db-cal-week-number" title="Week number">Wk</span></Show>
        <For each={headings()}>{({ col }) => (
          <span class="db-cal-weekday" aria-label={v.names.weekdays[col].long}>{v.names.weekdays[col].short}</span>
        )}</For>
      </div>
      <div ref={viewport.ref} class="db-cal-scroll db-cal-month-scroll" onScroll={viewport.scroll}>
        <div class="db-cal-track" style={{ height: `${weeks().length * rowHeight()}px` }}>
          <For each={visible()}>{(week) => {
            const cells = createMemo(() => week.days.filter(({ day }) => v.included(day)));
            const days = createMemo(() => cells().map(({ day }) => day));
            const lists = createMemo(() => days().map(v.entries));
            return (
              <section class="db-cal-week db-cal-month-grid" aria-label={`Week ${week.week}`}
                style={{ top: `${(week.start - weeks()[0].start) / 7 * rowHeight()}px`, height: `${rowHeight()}px` }}>
                <Show when={v.weekNumbers}><div class="db-cal-week-number" aria-label={`Week ${week.week}`}>{v.names.number(week.week)}</div></Show>
                <For each={cells()}>{({ day, inMonth }, i) => (
                  <div class="db-cal-cell" classList={{ 'is-outside': !inMonth, 'is-today': day === v.today, 'is-focused': day === v.focused() }}
                    style={{ 'grid-column': (v.weekNumbers ? 2 : 1) + i(), 'grid-row': '1 / -1' }}
                    data-calendar-drop={day} data-calendar-date={dayKey(day)}
                    onClick={() => v.actions.focusDay(day)} onDblClick={() => v.create(day)}>
                    <DayButton view={v} day={day} />
                  </div>
                )}</For>
                <CalendarBars view={v} days={days()} lists={lists()} firstTrack={v.weekNumbers ? 2 : 1} lanes={lanes()} month cellWidth={cellWidth()} unit={viewport.unit()} />
              </section>
            );
          }}</For>
        </div>
      </div>
    </div>
  );
}

export function CalendarHours(v: CalendarViewProps) {
  const viewport = createViewport();
  let root!: HTMLDivElement;
  const days = createMemo(() => v.mode === 'day' ? [v.anchor] : Array.from({ length: 7 }, (_, i) => startOfWeek(v.anchor, v.weekSystem) + i).filter(v.included));
  const hours = () => viewport.unit() * 7;
  const height = () => hours() * 24;
  const firstHour = createMemo(() => Math.max(0, Math.floor(viewport.box().top / hours()) - 1));
  const lastHour = createMemo(() => Math.min(24, Math.ceil((viewport.box().top + viewport.box().height) / hours()) + 1));
  const shownHours = createMemo(() => Array.from({ length: lastHour() - firstHour() }, (_, i) => firstHour() + i));
  const allDay = createMemo(() => days().map((day) => v.entries(day).filter((entry) => !entry.start?.time)));
  const columns = createMemo(() => Math.max(1, Math.min(6, Math.floor((viewport.box().width - viewport.unit() * 8) / days().length / (viewport.unit() * 6)))));
  const hasAllDay = () => allDay().some((rows) => rows.length);
  const allDayLanes = () => hasAllDay() ? Math.min(4, Math.max(...allDay().map((rows) => rows.length)) + (allDay().some((rows) => rows.length > 3) ? 1 : 0)) : 1;
  useDayFocus(v.focusRequest, () => root);
  createEffect(on(() => v.mode, () => {
    const el = viewport.el();
    if (el) { el.scrollTop = hours() * 8; viewport.read(); }
  }));

  return (
    <div ref={root} class="db-cal-hours" style={{ '--cal-days': days().length, '--cal-timeline-height': `${height()}px` }}>
      <Show when={v.mode === 'week'}><div class="db-cal-time-head db-cal-time-grid">
        <div class="db-cal-time-label">
          <Show when={v.weekNumbers}><span title="Week number">Wk {v.names.number(weekNumber(v.anchor, v.weekSystem).week)}</span></Show>
        </div>
        <For each={days()}>{(day) => (
          <div class="db-cal-time-heading" classList={{ 'is-today': day === v.today, 'is-focused': day === v.focused() }}
            data-calendar-drop={day} data-calendar-date={dayKey(day)} onDblClick={(e) => { if (e.target === e.currentTarget) v.create(day); }}>
            <DayButton view={v} day={day} label={`${v.names.weekdays[(weekday(day) - v.weekSystem.firstDay + 7) % 7].short} ${v.names.dayNumber(day)}`} />
          </div>
        )}</For>
      </div></Show>
      <div class="db-cal-all-day db-cal-time-grid" style={{ '--cal-all-day-lanes': allDayLanes() }}>
        <div class="db-cal-time-label" style={{ 'grid-row': '1 / -1' }} data-calendar-date={v.mode === 'day' ? dayKey(v.anchor) : undefined}>
          <Show when={v.mode === 'day'} fallback="All day"><DayButton view={v} day={v.anchor} label="All day" /></Show>
        </div>
        <For each={days()}>{(day, i) => (
          <div class="db-cal-all-day-cell" style={{ 'grid-column': i() + 2, 'grid-row': '1 / -1' }}
            data-calendar-drop={day} onClick={() => v.actions.focusDay(day)} onDblClick={() => v.create(day)} />
        )}</For>
        <CalendarBars view={v} days={days()} lists={allDay()} firstTrack={2} lanes={3} />
      </div>
      <div ref={viewport.ref} class="db-cal-scroll db-cal-hour-scroll" onScroll={viewport.scroll} aria-label="Hours">
        <div class="db-cal-timeline db-cal-time-grid">
          <div class="db-cal-hour-labels">
            <For each={shownHours()}>{(hour) => (
              <span style={{ top: `${hour * hours()}px` }}>{v.actions.hour(hour)}</span>
            )}</For>
          </div>
          <For each={days()}>{(day) => {
            const blocks = createMemo(() => {
              const buckets: ReturnType<typeof timedBlocks<ResultRow>>[] = Array.from({ length: 24 }, () => []);
              let extra = 0;
              for (const block of timedBlocks(day, v.entries(day))) {
                if (block.column >= columns()) { extra++; continue; }
                for (let h = Math.floor(block.start / 60); h < Math.ceil(block.end / 60); h++) buckets[h].push(block);
              }
              return { buckets, extra };
            });
            const shown = keyedList(() => [...new Set(blocks().buckets.slice(firstHour(), lastHour()).flat())], entryKey);
            const now = () => minutesOf(v.clock());
            return (
              <div class="db-cal-time-day" classList={{ 'is-today': day === v.today }}
                data-calendar-drop={day} data-calendar-time="" onClick={(e) => { if (e.target === e.currentTarget) v.actions.focusDay(day); }}
                onDblClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                  v.create(day, Math.max(0, Math.min(1425, Math.round(y / hours() * 4) * 15)));
                }}>
                <For each={shownHours()}>{(hour) => <div class="db-cal-hour-line" style={{ top: `${hour * hours()}px` }} />}</For>
                <For each={shown()}>{({ item: block }) => {
                  const n = () => Math.min(block().columns, columns());
                  return <CalendarEntry actions={v.actions} entry={block().entry} day={day} time vertical overlap={block().columns > 1}
                    endEdge={block().entry.last === day} continued={block().entry.start!.day < day} endsLater={block().entry.last > day}
                    style={{
                      top: `${block().start / 60 * hours()}px`,
                      height: `${(block().end - block().start) / 60 * hours()}px`,
                      left: `${block().column / n() * 100}%`,
                      width: `${100 / n()}%`,
                    }} />;
                }}</For>
                <Show when={day === v.today && now() >= firstHour() * 60 && now() <= lastHour() * 60}>
                  <div class="db-cal-now" aria-label="Current time" style={{ top: `${now() / 60 * hours()}px` }} />
                </Show>
                <Show when={blocks().extra}>
                  <div class="db-cal-time-overflow"><More view={v} day={day} count={blocks().extra} /></div>
                </Show>
              </div>
            );
          }}</For>
        </div>
      </div>
    </div>
  );
}

type VirtualRows = { count: number; render: (index: number) => JSX.Element };

function CalendarRows(p: {
  rows: VirtualRows; class?: string; label: string; dense?: boolean;
  focusRequest?: CalendarViewProps['focusRequest']; dayIndex?: (day: number) => number;
}) {
  const viewport = createViewport();
  const rowHeight = () => viewport.unit() * (p.dense ? 4 : 5);
  const visible = createMemo(() => {
    const from = Math.max(0, Math.min(p.rows.count - 1, Math.floor(viewport.box().top / rowHeight()) - 2));
    const to = Math.min(p.rows.count, Math.ceil((viewport.box().top + viewport.box().height) / rowHeight()) + 2);
    return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
  });
  if (p.focusRequest && p.dayIndex) {
    useDayFocus(p.focusRequest, viewport.el, (day) => {
      const i = p.dayIndex!(day);
      if (i >= 0) viewport.reveal(i * rowHeight(), rowHeight());
    });
  }
  return (
    <div ref={viewport.ref} class={`db-cal-scroll db-cal-list ${p.class ?? ''}`} aria-label={p.label} onScroll={viewport.scroll}>
      <div role="list" class="db-cal-track" style={{ height: `${p.rows.count * rowHeight()}px` }}>
        <For each={visible()}>{(i) => (
          <div role="listitem" aria-setsize={p.rows.count} aria-posinset={i + 1} class="db-cal-list-row"
            style={{ top: `${i * rowHeight()}px`, height: `${rowHeight()}px` }}>
            {p.rows.render(i)}
          </div>
        )}</For>
      </div>
    </div>
  );
}

export function CalendarList(p: { view: CalendarViewProps; rows: Entry[]; day?: number; label: string; class?: string }) {
  const rows = {
    get count() { return p.rows.length; },
    render: (i: number) => <EntryAt entry={() => p.rows[i]}>{(entry) => (
      <CalendarEntry actions={p.view.actions} entry={entry()} day={p.day} time
        startEdge={p.day === undefined} endEdge={p.day !== undefined && entry().start?.day !== entry().last} />
    )}</EntryAt>,
  };
  return <CalendarRows rows={rows} class={p.class} label={p.label} />;
}

export function CalendarAgenda(p: CalendarViewProps & { days: number[] }) {
  const groups = createMemo(() => {
    let count = 0;
    const days: { day: number; start: number; entries: Entry[] }[] = [];
    for (const day of p.days) {
      const entries = p.entries(day);
      if (entries.length || day === p.focused()) {
        days.push({ day, start: count, entries });
        count += entries.length + 1;
      }
    }
    return { days, count };
  });
  const rowFor = (i: number) => {
    const days = groups().days;
    let lo = 0;
    let hi = days.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid].start <= i) lo = mid + 1;
      else hi = mid;
    }
    const group = days[lo - 1];
    return group ? { day: group.day, entry: group.entries[i - group.start - 1] } : undefined;
  };
  const rows = {
    get count() { return groups().count; },
    render: (i: number) => {
      const row = createMemo(() => rowFor(i));
      return <Show when={row()}>{(r) => (
        <Show when={r().entry} fallback={
          <div class="db-cal-agenda-heading" data-calendar-drop={r().day} data-calendar-date={dayKey(r().day)}
            data-today={r().day === p.today} onDblClick={(e) => { if (e.target === e.currentTarget) p.create(r().day); }}>
            <DayButton view={p} day={r().day} label={p.names.dayHeading(r().day)} />
          </div>
        }>
          {(entry) => <EntryAt entry={entry}>{(current) => <CalendarEntry actions={p.actions} entry={current()} day={r().day} time agenda />}</EntryAt>}
        </Show>
      )}</Show>;
    },
  };
  return <CalendarRows rows={rows} class="db-cal-agenda" label="Agenda" dense focusRequest={p.focusRequest}
    dayIndex={(day) => groups().days.find((g) => g.day === day)?.start ?? -1} />;
}
