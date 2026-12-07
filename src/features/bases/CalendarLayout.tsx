import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { yieldTask } from '@/core/yieldTask';
import { installHoverPreview } from '@/editor/render/hover';
import { firstOfMonth, localeNames, monthOf } from '@/features/panes/calendar/calendarModel';
import { glazeOf } from '@/features/skin/panes/folderColorState';
import { appLocale, calendarPrefs } from '@/features/workflow/periodic/config';
import { formatDay } from '@/features/workflow/periodic/periodFormat';
import {
  addMonthsClamped, dayFromDate, dayKey, dayOf, parseDayKey, startOfWeek, weekday, weekSystemFor, ymd,
} from '@/features/workflow/periodic/periodDates';
import { dayjs } from '@/features/workflow/shared/dates';
import { Icon } from '@/ui/primitives';
import { boardTitle } from './BoardCard';
import { BoardFilter, createBoardFilter } from './BoardFilter';
import { trackBoardPointer } from './boardPointer';
import type { CalendarEntryActions, CalendarField } from './CalendarEntry';
import { CalendarAgenda, CalendarHours, CalendarList, CalendarMonth, type CalendarViewProps, type Entry } from './CalendarViews';
import { editCalendarEntry, moveDate, type CalendarTarget, type DateEdit } from './calendarEdits';
import { calendarEntry, CalendarIndex, minutesOf, type CalendarMode, type CalendarOptions } from './calendarEntries';
import { formatDate } from './cell';
import { columnLabel, parsePropertyId, toStr, type ResultRow } from './engine';
import { columnInfos, summaryText, type LayoutProps } from './layout';
import { openRow, rowOpenTarget } from './rowOpen';
import { Popover } from './ui/Popover';
import { columnType, optionColor, sameProperty, tesseraOptions } from './viewOptions';
import './calendar.css';

const modes: { id: CalendarMode; label: string; key: string }[] = [
  { id: 'month', label: 'Month', key: 'm' },
  { id: 'week', label: 'Week', key: 'w' },
  { id: 'day', label: 'Day', key: 'd' },
  { id: 'agenda', label: 'Agenda', key: 'a' },
];
const emptyOptions: CalendarOptions = {};
const noFields: string[] = [];
const noEntries: Entry[] = [];

export function CalendarLayout(props: LayoutProps & { emptyState: () => JSX.Element }) {
  const { app, ctl } = props;
  const viewIndex = ctl.viewIndex();
  const options = () => tesseraOptions(ctl.view()).calendar ?? emptyOptions;
  const save = (patch: Partial<CalendarOptions>) => ctl.editOptions(viewIndex, (t) => {
    const calendar = { ...t.calendar, ...patch };
    for (const key of Object.keys(patch) as (keyof CalendarOptions)[]) {
      if (calendar[key] === undefined) delete calendar[key];
    }
    t.calendar = calendar;
  });
  const mode = createMemo(() => modes.find((m) => m.id === options().mode)?.id ?? 'month');
  const [clock, setClock] = createSignal(new Date());
  const today = createMemo(() => dayFromDate(clock()));
  const anchor = createMemo(() => {
    const { day } = options();
    return (typeof day === 'string' ? parseDayKey(day) : null) ?? today();
  });
  const prefs = createMemo(() => calendarPrefs(app));
  const [locale] = createSignal(appLocale());
  const systemTime = new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' });
  const systemHour = new Intl.DateTimeFormat(locale(), { hour: 'numeric' });
  const number = new Intl.NumberFormat(locale());
  const ws = createMemo(() => weekSystemFor(options().weekStart ?? prefs().weekStart, locale()),
    undefined, { equals: (a, b) => a.firstDay === b.firstDay && a.minDays === b.minDays });
  const names = createMemo(() => localeNames(locale(), ws()));
  const timePattern = createMemo(() => app.settings.store.editor.dateTimeFormat?.match(/[Hh]{1,2}[^A-Za-z]*m{1,2}(?:\s*[Aa])?/)?.[0]);
  const formatTime = (value: Date | number) => {
    const date = typeof value === 'number' ? new Date(2000, 0, 15, 0, value) : value;
    const pattern = timePattern();
    return pattern ? dayjs(date).format(pattern) : systemTime.format(date);
  };
  const weekdaysOnly = createMemo(() => options().weekends === false);
  const included = (day: number) => !weekdaysOnly() || (weekday(day) !== 0 && weekday(day) !== 6);
  const availableDay = (day: number, direction = 1) => {
    while (!included(day)) day += direction;
    return day;
  };
  const displayed = createMemo(() => availableDay(anchor(), anchor() > today() ? -1 : 1));
  const [focused, setFocused] = createSignal(displayed());
  const [focusRequest, setFocusRequest] = createSignal<{ day: number }>();
  const [step, setStep] = createSignal(0);
  const [panel, setPanel] = createSignal<{ type: 'picker' | 'options' | 'more'; anchor: HTMLElement; day?: number }>();
  const [tray, setTray] = createSignal(false);
  const [message, setMessage] = createSignal('');
  let root!: HTMLDivElement;
  let stage!: HTMLDivElement;
  let ghost: HTMLDivElement | undefined;
  let endPointer: (() => void) | undefined;
  let highlighted: HTMLElement | undefined;

  onMount(() => {
    onCleanup(installHoverPreview(app, root, () => props.sourcePath));
    const timer = setInterval(() => setClock(new Date()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => endPointer?.());

  const field = (id: string): CalendarField => {
    const col = { id, ...parsePropertyId(id), label: columnLabel(ctl.def(), id) };
    const index = props.result.columns.findIndex((other) => sameProperty(other.id, id));
    const type = columnType(app, ctl.view(), col);
    const colors = tesseraOptions(ctl.view()).optionColors;
    const colorKey = colors?.[id] || col.kind !== 'note' ? id : col.name;
    return {
      col, index, type, numberFormat: tesseraOptions(ctl.view()).numberFormat?.[id],
      value: (row) => col.kind === 'file' ? row.file.fileProp(col.name)
        : col.kind === 'note' ? row.file.note(col.name)
          : index >= 0 ? row.cells[index] : props.result.formulaValue?.(row, col.name) ?? null,
      color: (value) => optionColor(ctl.view(), colorKey, value),
    };
  };
  const properties = createMemo(() => {
    props.result.columns;
    return untrack(() => ctl.availableProperties());
  });
  const dateProperties = createMemo(() => properties().filter((p) => {
    if (p.kind === 'file') return p.id === 'file.ctime' || p.id === 'file.mtime';
    if (p.kind === 'formula') return true;
    const type = ctl.propertyType(parsePropertyId(p.id).name);
    return type === 'date' || type === 'datetime';
  }));
  const dateId = createMemo(() => {
    const id = options().date;
    return typeof id === 'string' ? id : dateProperties().find((p) => p.kind === 'note')?.id ?? '';
  });
  const endId = createMemo(() => {
    const id = options().end;
    return typeof id === 'string' && !sameProperty(dateId(), id) ? id : '';
  });
  const dateField = createMemo(() => dateId() ? field(dateId()) : undefined);
  const endField = createMemo(() => endId() ? field(endId()) : undefined);
  const fieldsIds = createMemo(() => Array.isArray(options().fields) ? options().fields! : noFields);
  const fields = createMemo(() => fieldsIds().filter((id) => typeof id === 'string' && id !== 'file.name').map(field));
  const colorId = createMemo(() => {
    const id = options().color;
    return typeof id === 'string' ? id : 'file.folder';
  });
  const colorField = createMemo(() => colorId() ? field(colorId()) : undefined);
  const color = (row: ResultRow) => {
    const column = colorField();
    if (!column) return {};
    if (column.col.id === 'file.folder') {
      const glaze = glazeOf(row.path);
      if (glaze) return { glaze };
    }
    const value = toStr(column.value(row));
    return value ? { chip: column.color(value) } : {};
  };

  const [indexState, setIndexState] = createSignal<{ index: CalendarIndex<ResultRow> }>();
  const [indexError, setIndexError] = createSignal('');
  let indexed: { index: CalendarIndex<ResultRow>; result: LayoutProps['result']; start: string; end: string } | undefined;
  const readProperty = (result: LayoutProps['result'], id: string) => {
    const { kind, name } = parsePropertyId(id);
    if (!id) return () => undefined;
    if (kind === 'file') return (row: ResultRow) => row.file.fileProp(name);
    if (kind === 'note') return (row: ResultRow) => row.file.raw(name);
    const position = result.columns.findIndex((col) => col.id === id);
    return (row: ResultRow) => position >= 0 ? row.cells[position] : result.formulaValue?.(row, name);
  };
  createEffect(() => {
    const result = props.result;
    const start = dateId();
    const end = endId();
    if (!start) { indexed = undefined; setIndexState(undefined); return; }
    const readStart = readProperty(result, start);
    const readEnd = readProperty(result, end);
    const makeEntry = (row: ResultRow, rank: number) => calendarEntry(row, rank, readStart(row), readEnd(row));
    const changes = result.rowChanges;
    if (indexed && indexed.start === start && indexed.end === end && changes?.previous === indexed.result.rows) {
      for (const [path, row] of changes.rows) indexed.index.set(path, row && makeEntry(row, -1));
      indexed.result = result;
      setIndexState({ index: indexed.index });
      return;
    }
    if (!indexed || indexed.start !== start || indexed.end !== end) setIndexState(undefined);
    setIndexError('');
    const index = new CalendarIndex<ResultRow>((a, b) => a.rank >= 0 && b.rank >= 0
      ? a.rank - b.rank : result.compareRows?.(a.row, b.row) ?? a.rank - b.rank);
    let stopped = false;
    onCleanup(() => { stopped = true; });
    void (async () => {
      let since = performance.now();
      for (let i = 0; i < result.rows.length; i++) {
        if (i % 64 === 0 && performance.now() - since >= 4) {
          await yieldTask();
          if (stopped) return;
          since = performance.now();
        }
        const row = result.rows[i];
        index.set(row.path, makeEntry(row, i));
      }
      indexed = { index, result, start, end };
      setIndexState({ index });
    })().catch(() => { if (!stopped) setIndexError('The calendar could not read its date properties.'); });
  });

  const filter = createBoardFilter(props);
  const entries = (day: number) => {
    const list = indexState()?.index.day(day) ?? noEntries;
    const matches = filter.matches();
    return matches ? list.filter((entry) => matches.has(entry.row.path)) : list;
  };
  const undatedCount = createMemo(() => {
    const index = indexState()?.index;
    const matches = filter.matches();
    if (!index) return 0;
    return matches ? index.undated().filter((entry) => matches.has(entry.row.path)).length : index.undatedCount;
  });
  const undated = createMemo(() => {
    if (!tray()) return noEntries;
    const list = indexState()?.index.undated() ?? noEntries;
    const matches = filter.matches();
    return matches ? list.filter((entry) => matches.has(entry.row.path)) : list;
  });
  const period = createMemo(() => {
    const day = displayed();
    const wsValue = ws();
    const kind = mode();
    const first = kind === 'week' ? startOfWeek(day, wsValue) : kind === 'day' ? day : firstOfMonth(monthOf(day));
    const end = kind === 'week' ? first + 7 : kind === 'day' ? first + 1 : firstOfMonth(monthOf(day) + 1);
    return { first, end, days: Array.from({ length: end - first }, (_, i) => first + i).filter(included) };
  }, undefined, { equals: (a, b) => a.first === b.first && a.end === b.end && a.days.length === b.days.length });
  const periodEntries = createMemo(() => {
    const list = indexState()?.index.period(period().days) ?? new Set<Entry>();
    const matches = filter.matches();
    if (!matches) return list;
    for (const entry of list) if (!matches.has(entry.row.path)) list.delete(entry);
    return list;
  });
  const summaries = createMemo(() => {
    const result = props.result;
    if (!result.columns.some((col) => col.summary)) return [];
    return result.summarizeRows?.([...periodEntries()].map((entry) => entry.row)) ?? [];
  });
  const infos = createMemo(() => summaries().length ? columnInfos(props) : []);

  const focusDay = (day: number) => setFocused(day);
  const navigate = (day: number, nextMode = mode(), moveFocus = false) => {
    const next = availableDay(day, day < focused() ? -1 : 1);
    if (moveFocus) stage.focus({ preventScroll: true });
    batch(() => {
      if (day !== anchor() || nextMode !== mode()) {
        setStep((i) => i + 1);
        save({ day: dayKey(next), mode: nextMode });
      }
      setFocused(next);
      setFocusRequest(moveFocus ? { day: next } : undefined);
      setPanel(undefined);
    });
  };
  const relative = (amount: number, focus = false) => {
    const kind = mode();
    const day = displayed();
    navigate(kind === 'month' || kind === 'agenda' ? addMonthsClamped(day, amount) : day + amount * (kind === 'week' ? 7 : 1), kind, focus);
  };
  const makeNote = (day: number, minute?: number) => {
    const start = dateField();
    if (!start || start.col.kind !== 'note' || !ctl.writable()) {
      app.ui.notice(start ? `“${start.col.label}” is read-only. Choose a note property to create dated entries.` : 'Choose a date property in Calendar options first.');
      return;
    }
    try {
      props.newPage({ [start.col.name]: moveDate(null, { day, minute }, start.type === 'datetime') });
    } catch (err) {
      app.ui.notice((err as Error).message, { kind: 'error' });
    }
  };

  const readOnly = (entry: Entry, action: DateEdit) => {
    const start = dateField();
    const end = endField();
    if (!ctl.writable() || entry.row.file.rec.ext !== 'md') return 'Only Markdown notes can be rescheduled.';
    if ([start, end].some((field) => field?.col.kind === 'note' && Array.isArray(entry.row.file.raw(field.col.name)))) {
      return 'Calendar edits require a single date per property.';
    }
    if (start?.col.kind !== 'note') return `“${start?.col.label ?? 'Date'}” is read-only.`;
    if ((action === 'end' || entry.end) && end?.col.kind !== 'note') return 'The end date is read-only.';
    return '';
  };
  const pointer: CalendarEntryActions['pointer'] = (event, element, entry, action, entryDay) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    endPointer?.();
    const reason = readOnly(entry, action);
    type Point = { x: number; y: number };
    const hit = ({ x, y }: Point) => {
      let rowTarget: { day: number; target: HTMLElement } | undefined;
      for (const item of document.elementsFromPoint(x, y)) {
        const drop = item.closest<HTMLElement>('[data-calendar-drop]');
        if (drop && stage.contains(drop)) return { day: Number(drop.dataset.calendarDrop), target: drop };
        const row = item.closest<HTMLElement>('[data-calendar-entry-day]');
        if (row && stage.contains(row)) rowTarget ??= { day: Number(row.dataset.calendarEntryDay), target: row };
      }
      return rowTarget;
    };
    const origin = { x: event.clientX, y: event.clientY };
    const minuteAt = (target: HTMLElement | undefined, y: number) => {
      if (!target?.hasAttribute('data-calendar-time')) return undefined;
      const rect = target.getBoundingClientRect();
      return (y - rect.top) / rect.height * 1440;
    };
    const isTimed = element.classList.contains('is-timed');
    const originHit = entry.start && action === 'move' ? hit(origin) : undefined;
    const grabTime = isTimed && entry.start?.time && action === 'move'
      ? (minuteAt(originHit?.target, origin.y) ?? 0) - minutesOf(entry.start.time) : 0;
    const grabDay = action === 'move' && entry.start ? (originHit?.day ?? entryDay ?? entry.start.day) - entry.start.day : 0;
    const targetAt = (point: Point) => {
      const drop = hit(point);
      if (!drop) return undefined;
      const time = isTimed || (!entry.start && dateField()?.type === 'datetime') ? minuteAt(drop.target, point.y) : undefined;
      const minute = time !== undefined ? Math.round((time - grabTime) / 15) * 15 : undefined;
      const day = drop.day - grabDay;
      if (minute !== undefined && isTimed && action === 'move') {
        return { day: day + Math.floor(minute / 1440), minute: (minute % 1440 + 1440) % 1440, element: drop.target };
      }
      return { day, minute: minute === undefined ? undefined : Math.max(0, Math.min(action === 'end' ? 1440 : 1425, minute)), element: drop.target };
    };
    const clear = () => {
      ghost?.remove();
      ghost = undefined;
      highlighted?.removeAttribute('data-calendar-target');
      highlighted = undefined;
      element.removeAttribute('data-calendar-lifted');
      endPointer = undefined;
    };
    let startId = '';
    let finishId = '';
    let scroll: HTMLElement | null;
    let lastTarget = '';
    endPointer = trackBoardPointer(event, {
      start: () => {
        if (reason) {
          app.ui.notice(reason);
          return;
        }
        startId = dateId();
        finishId = endId();
        scroll = stage.querySelector('.db-cal-scroll');
        ghost = document.createElement('div');
        ghost.className = 'db-cal-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        document.body.append(ghost);
        element.setAttribute('data-calendar-lifted', '');
        setMessage(`Moving ${boardTitle(props, entry.row)}. Press Escape to cancel.`);
      },
      move: (point) => {
        if (!ghost) return false;
        let velocity = 0;
        if (scroll) {
          const rect = scroll.getBoundingClientRect();
          if (point.y >= rect.top && point.y <= rect.bottom && point.x >= rect.left && point.x <= rect.right) {
            if (point.y < rect.top + 32) velocity = -8;
            else if (point.y > rect.bottom - 32) velocity = 8;
          }
          if (velocity) scroll.scrollTop += velocity;
        }
        const drop = targetAt(point);
        if (highlighted !== drop?.element) {
          highlighted?.removeAttribute('data-calendar-target');
          highlighted = drop?.element;
          highlighted?.setAttribute('data-calendar-target', '');
        }
        const key = drop ? `${drop.day}:${drop.minute ?? ''}` : '';
        if (key !== lastTarget || !ghost.textContent) {
          lastTarget = key;
          const label = drop ? `${names().dayHeading(drop.day)}${drop.minute === undefined ? '' : ' · ' + formatTime(drop.minute)}` : '';
          ghost.textContent = label || boardTitle(props, entry.row);
          if (label) setMessage(label);
        }
        ghost.style.transform = `translate(${point.x + 12}px, ${point.y + 16}px)`;
        return velocity !== 0;
      },
      drop: (point) => {
        const target: CalendarTarget | undefined = ghost ? targetAt(point) : undefined;
        clear();
        setMessage('');
        const start = dateField();
        const end = endField();
        if (!target || !start || startId !== dateId() || finishId !== endId() || readOnly(entry, action)) return;
        const rawStart = entry.row.file.raw(start.col.name);
        const rawEnd = end?.col.kind === 'note' ? entry.row.file.raw(end.col.name) : undefined;
        let values: Record<string, string>;
        try {
          values = editCalendarEntry(entry, action, target, {
            start: { key: start.col.name, raw: rawStart, timed: start.type === 'datetime' },
            end: end ? { key: end.col.name, raw: rawEnd, timed: end.type === 'datetime', writable: end.col.kind === 'note' } : undefined,
          });
        } catch (err) {
          app.ui.notice((err as Error).message, { kind: 'error' });
          return;
        }
        if (!Object.keys(values).length) {
          app.ui.notice('The end date must follow the start date.');
          return;
        }
        const expected: Record<string, unknown> = {};
        if (start.col.kind === 'note') expected[start.col.name] = rawStart;
        if (end?.col.kind === 'note') expected[end.col.name] = rawEnd;
        for (const [key, value] of Object.entries(values)) {
          if (value === expected[key]) delete values[key];
        }
        if (!Object.keys(values).length) return;
        setFocused(target.day);
        void ctl.history.write([{ path: entry.row.path, values, expected }]).catch((err: Error) => {
          app.ui.notice(`Could not reschedule the entry: ${err.message}`, { kind: 'error' });
        });
      },
      cancel: () => { clear(); setMessage(''); },
    });
  };

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || !root.contains(e.target as Node) || (e.target as HTMLElement).closest('input, select, textarea, a, .db-cal-grip, .db-pop')) return;
    const key = e.key.toLowerCase();
    const day = focused();
    if (key === 'enter' && (e.target as Element).hasAttribute('data-calendar-focus')) {
      const first = entries(day)[0];
      if (!first) return;
      e.preventDefault();
      openRow(app, first.row.path, rowOpenTarget(e), props.peek);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const switchTo = modes.find((item) => item.key === key)?.id;
    if (switchTo) navigate(day, switchTo, true);
    else if (key === 't') navigate(today(), mode(), true);
    else if (key === 'n') makeNote(day);
    else if (key === 'pageup' || key === 'pagedown') relative(key === 'pageup' ? -1 : 1, true);
    else if (key.startsWith('arrow')) {
      const delta = key === 'arrowleft' ? -1 : key === 'arrowright' ? 1 : key === 'arrowup' ? -7 : 7;
      const next = availableDay(day + delta, Math.sign(delta));
      if (next < period().first || next >= period().end) navigate(next, mode(), true);
      else batch(() => { setFocused(next); setFocusRequest({ day: next }); });
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const actions: CalendarEntryActions = {
    layout: props, fields, color, time: formatTime,
    hour: (hour) => {
      const date = new Date(2000, 0, 15, hour);
      const pattern = timePattern();
      return pattern ? dayjs(date).format(pattern.replace(/[^A-Za-z]*m{1,2}/, '')) : systemHour.format(date);
    },
    dateLabel: ({ day, time }) => {
      if (time) return formatDate(time, true, app);
      const pattern = app.settings.store.editor.dateFormat;
      return pattern ? formatDay(day, pattern, ws()) : names().dayLong(day);
    },
    dateColumn: (edge) => edge === 'start' ? dateField() : endField(),
    allowed: (entry, action) => !readOnly(entry, action), pointer, focusDay,
  };
  const shared: CalendarViewProps = {
    get mode() { return mode(); }, get anchor() { return displayed(); }, get today() { return today(); }, clock,
    get weekSystem() { return ws(); }, get weekNumbers() { return options().weekNumbers ?? prefs().weekNumbers; },
    get names() { return names(); }, included, focused, focusRequest, entries,
    get compare() { return indexState()?.index.compare ?? ((a, b) => a.rank - b.rank); },
    create: makeNote, more: (day, anchor) => setPanel({ type: 'more', day, anchor }), actions,
  };
  const rangeFormat = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const utcDay = (day: number) => new Date(day * 86_400_000);
  const title = createMemo(() => {
    if (mode() === 'day') return names().dayHeading(displayed());
    if (mode() === 'week') return rangeFormat.formatRange(utcDay(period().days[0]), utcDay(period().days.at(-1)!));
    return names().monthTitle(monthOf(displayed()));
  });
  const showPanel = (type: 'picker' | 'options', anchor: HTMLElement) => setPanel(panel()?.type === type ? undefined : { type, anchor });
  const addDateProperty = async () => {
    const requested = await app.ui.prompt({ title: 'New date property', placeholder: 'Schedule date', confirmLabel: 'Add property' });
    const name = requested?.trim();
    if (!name) return;
    const existing = properties().find((p) => p.kind === 'note' && p.label.toLowerCase() === name.toLowerCase());
    if (existing && !dateProperties().includes(existing)) {
      app.ui.notice(`“${existing.label}” already has a different property type.`, { kind: 'error' });
      return;
    }
    save({ date: existing?.id ?? `note.${name}` });
  };
  const dateSelect = (end = false) => {
    const selected = () => end ? endId() : dateId();
    const candidates = () => dateProperties().filter((p) => !end || !sameProperty(dateId(), p.id));
    const label = end ? 'End date' : 'Date property';
    return (
      <label class="db-cal-option">
        <span>{label}</span>
        <select class="db-select" aria-label={label} value={selected()} disabled={!ctl.writable()}
          onChange={(e) => {
            const id = e.currentTarget.value;
            if (end) save({ end: id || undefined });
            else save({ date: id, ...(sameProperty(id, options().end) ? { end: undefined } : {}) });
          }}>
          <option value="">{end ? 'None' : 'Choose a property'}</option>
          <Show when={selected() && !candidates().some((p) => sameProperty(p.id, selected()))}>
            <option value={selected()}>{columnLabel(ctl.def(), selected())}</option>
          </Show>
          <For each={candidates()}>{(p) => <option value={sameProperty(p.id, selected()) ? selected() : p.id}>{p.label}{p.kind === 'note' ? '' : ' (read-only)'}</option>}</For>
        </select>
      </label>
    );
  };

  return (
    <div ref={root} class="db-cal" role="region" aria-label="Calendar view" onKeyDown={onKey}>
      <div class="db-cal-toolbar">
        <div class="db-cal-nav" role="group" aria-label="Calendar navigation">
          <button type="button" class="db-icon-btn" aria-label={`Previous ${mode() === 'agenda' ? 'month' : mode()}`} onClick={() => relative(-1)}><Icon name="chevron-left" size={16} /></button>
          <button type="button" class="db-icon-btn" aria-label={`Next ${mode() === 'agenda' ? 'month' : mode()}`} onClick={() => relative(1)}><Icon name="chevron-right" size={16} /></button>
          <button type="button" class="db-btn is-ghost" onClick={() => navigate(today())}>Today</button>
        </div>
        <div class="db-cal-period">
          <button type="button" class="db-cal-title" aria-label={`Choose month and year, ${title()}`} aria-haspopup="dialog"
            aria-expanded={panel()?.type === 'picker'} onClick={(e) => showPanel('picker', e.currentTarget)}>
            <span>{title()}</span><Icon name="chevron-down" size={14} />
          </button>
          <Show when={indexState()}>
            <span class="db-cal-count" role="status">{number.format(periodEntries().size)} {periodEntries().size === 1 ? 'entry' : 'entries'}</span>
          </Show>
        </div>
        <div class="db-cal-tools">
          <div class="db-cal-modes" role="group" aria-label="Calendar mode">
            <For each={modes}>{(item) => (
              <button type="button" class="db-cal-mode" aria-pressed={mode() === item.id} title={`${item.label} (${item.key.toUpperCase()})`}
                onClick={() => navigate(focused(), item.id)}>{item.label}</button>
            )}</For>
          </div>
          <BoardFilter layout={props} filter={filter} calendar />
          <button type="button" class="db-icon-btn" aria-label="Calendar options" aria-haspopup="dialog" title="Calendar options"
            aria-expanded={panel()?.type === 'options'} onClick={(e) => showPanel('options', e.currentTarget)}><Icon name="settings" size={16} /></button>
        </div>
      </div>

      <div class="db-cal-sr" aria-live="polite">{message()}</div>
      <Show when={filter.working()}><div class="db-cal-status" role="status">Filtering entries…</div></Show>
      <div ref={stage} class="db-cal-stage" tabIndex={-1} data-calendar-mode={mode()} data-period-step={step() ? step() % 2 : undefined}
        aria-keyshortcuts="T M W D A N PageUp PageDown ArrowLeft ArrowRight ArrowUp ArrowDown">
        <Show when={dateId()} fallback={
          <div class="db-cal-state">
            <Icon name="calendar-days" size={24} />
            <strong>Choose a date property</strong>
            <span>Pick the property that places notes on the calendar.</span>
            <button type="button" class="db-btn" onClick={(e) => showPanel('options', e.currentTarget)}>Choose property</button>
          </div>
        }>
          <Show when={!indexError()} fallback={<div class="db-cal-state" role="alert">{indexError()}</div>}>
            <Show when={indexState()} fallback={<div class="db-cal-state" role="status" aria-busy="true">Loading calendar…</div>}>
              <Show when={props.result.rows.length} fallback={<props.emptyState />}>
                <Show when={filter.matches()?.size !== 0} fallback={
                  <div class="db-cal-state">
                    <Icon name="search" size={24} />
                    <strong>No entries match the quick filter</strong>
                    <button type="button" class="db-btn" onClick={filter.clear}>Clear quick filter</button>
                  </div>
                }>
                  <Show when={mode() === 'month'}><CalendarMonth {...shared} /></Show>
                  <Show when={mode() === 'week' || mode() === 'day'}><CalendarHours {...shared} /></Show>
                  <Show when={mode() === 'agenda'}><CalendarAgenda {...shared} days={period().days} /></Show>
                  <Show when={!periodEntries().size && mode() === 'agenda'}>
                    <div class="db-cal-status">No entries in this period</div>
                  </Show>
                </Show>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>
      <Show when={summaries().some((s) => !!s)}>
        <div class="db-cal-summary" aria-label="Calculations for this period">
          <For each={summaries()}>{(summary, i) => (
            <Show when={summary}>{(s) => <span><strong>{props.result.columns[i()].label}</strong> {summaryText(s(), infos()[i()], app)}</span>}</Show>
          )}</For>
        </div>
      </Show>
      <Show when={undatedCount()}>
        <section class="db-cal-tray" aria-label="No date entries">
          <button type="button" class="db-cal-tray-toggle" aria-expanded={tray()} onClick={() => setTray(!tray())}>
            <Icon name={tray() ? 'chevron-down' : 'chevron-right'} size={14} /><span>No date</span>
            <span class="db-cal-count">{names().number(undatedCount())}</span>
          </button>
          <Show when={tray()}>
            <CalendarList view={shared} rows={undated()} label="No date entries" class="db-cal-undated" />
          </Show>
        </section>
      </Show>
      <Show when={panel()} keyed>{(p) => (
        <Show when={p.type === 'options'} fallback={
          <Show when={p.type === 'picker'} fallback={
            <Popover anchor={p.anchor} label={names().dayLong(p.day!)} class="db-cal-more-pop" onClose={() => setPanel(undefined)}>
              <h3>{names().dayHeading(p.day!)}</h3>
              <CalendarList view={shared} rows={entries(p.day!)} day={p.day} label="Entries for this day" />
            </Popover>
          }>
            <CalendarPicker day={displayed()} names={names()} anchor={p.anchor} close={() => setPanel(undefined)}
              choose={(day) => navigate(day)} />
          </Show>
        }>
          <Popover anchor={p.anchor} label="Calendar options" class="db-cal-options-pop" placement="bottom-end" onClose={() => setPanel(undefined)}>
            <h3>Calendar options</h3>
            {dateSelect()}
            <Show when={!dateId() && ctl.writable()}>
              <button type="button" class="db-btn is-ghost db-cal-add-date" onClick={() => void addDateProperty()}>
                <Icon name="plus" size={14} /> New date property
              </button>
            </Show>
            {dateSelect(true)}
            <label class="db-cal-option">
              <span>Color by</span>
              <select class="db-select" value={colorId()} onChange={(e) => save({ color: e.currentTarget.value })}>
                <option value="">Calendar color</option>
                <For each={properties()}>{(item) => <option value={item.id}>{item.label}</option>}</For>
              </select>
            </label>
            <label class="db-cal-option">
              <span>Week starts on</span>
              <select class="db-select" value={options().weekStart ?? ''} onChange={(e) => {
                const choice = e.currentTarget.value as CalendarOptions['weekStart'] | '';
                save({ weekStart: choice || undefined });
              }}>
                <option value="">App setting</option><option value="monday">Monday</option><option value="sunday">Sunday</option>
                <option value="saturday">Saturday</option><option value="locale">System locale</option>
              </select>
            </label>
            <label class="db-cal-check"><input type="checkbox" checked={!weekdaysOnly()} onChange={(e) => {
              const weekends = e.currentTarget.checked;
              save({ weekends: weekends ? undefined : false });
              if (!included(focused())) setFocused(displayed());
            }} /> Show weekends</label>
            <label class="db-cal-check"><input type="checkbox" checked={shared.weekNumbers}
              onChange={(e) => save({ weekNumbers: e.currentTarget.checked })} /> Show week numbers</label>
            <fieldset class="db-cal-fields-picker">
              <legend>Entry properties</legend>
              <For each={properties().filter((item) => item.id !== 'file.name')}>{(item) => (
                <label class="db-cal-check">
                  <input type="checkbox" checked={fieldsIds().includes(item.id)} onChange={(e) => {
                    const ids = fieldsIds();
                    save({ fields: e.currentTarget.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id) });
                  }} /> {item.label}
                </label>
              )}</For>
            </fieldset>
          </Popover>
        </Show>
      )}</Show>
    </div>
  );
}

function CalendarPicker(p: {
  day: number; names: ReturnType<typeof localeNames>; anchor: HTMLElement; close: () => void; choose: (day: number) => void;
}) {
  const initial = ymd(p.day);
  const [year, setYear] = createSignal(String(initial.y));
  const valid = () => /^\d{1,4}$/.test(year()) && Number(year()) > 0;
  return (
    <Popover anchor={p.anchor} label="Choose month and year" class="db-cal-picker" onClose={p.close}>
      <div class="db-cal-picker-year">
        <button type="button" class="db-icon-btn" aria-label="Previous year" disabled={!valid() || Number(year()) <= 1}
          onClick={() => setYear(String(Number(year()) - 1))}><Icon name="chevron-left" size={16} /></button>
        <input type="number" min="1" max="9999" aria-label="Year" class="db-input" value={year()} onInput={(e) => setYear(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && valid()) p.choose(dayOf(Number(year()), initial.m, 1)); }} />
        <button type="button" class="db-icon-btn" aria-label="Next year" disabled={!valid() || Number(year()) >= 9999}
          onClick={() => setYear(String(Number(year()) + 1))}><Icon name="chevron-right" size={16} /></button>
      </div>
      <div class="db-cal-picker-months">
        <For each={p.names.months}>{(name, i) => (
          <button type="button" class="db-btn is-ghost" disabled={!valid()} aria-pressed={Number(year()) === initial.y && i() === initial.m}
            onClick={() => p.choose(dayOf(Number(year()), i(), 1))}>{name}</button>
        )}</For>
      </div>
    </Popover>
  );
}
