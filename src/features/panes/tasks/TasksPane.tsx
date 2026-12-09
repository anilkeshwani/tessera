import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { IconButton } from '@/ui/primitives/controls';
import { EmptyState, FilterBox, isMod, openFileFor, SectionHeader } from '../shared/common';
import { VarList, type VarListHandle } from '../shared/VarList';
import { formatClock, parseClock, todayDay, weekStart } from './model/days';
import { PRIORITIES, type Priority } from './model/fields';
import { dayLabel, defaultCompare, groupTasks, sortTasks, type GroupKey, type SortKey } from './model/query';
import { parseRule, ruleLabel } from './model/recurrence';
import { STATUSES, isClosed } from './model/status';
import type { Task } from './model/task';
import { editTasks, reschedule, setFieldOf, setStatusOf, toggleTasks } from './actions';
import { openDatePopover, openStatusPopover, type DateChoice } from './ui/popovers';
import { setField } from './model/fields';
import { formatDay } from './model/days';
import { setTaskSettings, taskSettings } from './settings';
import type { TaskIndex } from './taskIndex';
import './tasks.css';

export type ViewId = 'today' | 'upcoming' | 'overdue' | 'nodate' | 'all';

export const VIEWS: { id: ViewId; label: string; group: GroupKey }[] = [
  { id: 'today', label: 'Today', group: 'due' },
  { id: 'upcoming', label: 'Upcoming', group: 'due' },
  { id: 'overdue', label: 'Overdue', group: 'file' },
  { id: 'nodate', label: 'No date', group: 'file' },
  { id: 'all', label: 'All', group: 'due' },
];

const isOpen = (t: Task) => t.type !== 'done' && t.type !== 'cancelled';
/** A task whose start date is still ahead is not actionable yet. */
const started = (t: Task, today: number) => t.start === undefined || t.start <= today;

/** Whether `t` belongs in view `v` on `today`. Closed tasks show only in "All" with "Show done". */
export function inView(v: ViewId, t: Task, today: number): boolean {
  const day = t.due ?? t.scheduled;
  switch (v) {
    case 'today': return isOpen(t) && started(t, today) && day !== undefined && day <= today;
    case 'upcoming': return isOpen(t) && day !== undefined && day > today;
    case 'overdue': return isOpen(t) && day !== undefined && day < today;
    case 'nodate': return isOpen(t) && day === undefined && started(t, today);
    default: return true;
  }
}

type Row = { kind: 'head'; key: string; title: string; count: number; open: boolean; day?: number; clear?: boolean } | { kind: 'task'; key: string; task: Task; depth: number };

const keyOf = (t: Task) => `${t.path}\u0000${t.line}`;
const PANE_STATE = 'tessera:tasks-pane';

interface PaneState {
  view: ViewId;
  group: Partial<Record<ViewId, GroupKey>>;
  sort: SortKey | 'default';
  showDone: boolean;
}

function loadState(): PaneState {
  const base: PaneState = { view: 'today', group: {}, sort: 'default', showDone: false };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(PANE_STATE) ?? '{}') };
  } catch {
    return base;
  }
}

/** Puts each subtask right after its parent when both are in the same list. */
function nest(tasks: Task[]): { task: Task; depth: number }[] {
  const at = new Map<string, Task>();
  for (const t of tasks) at.set(keyOf(t), t);
  const kids = new Map<Task, Task[]>();
  const roots: Task[] = [];
  for (const t of tasks) {
    const parent = t.parent !== undefined ? at.get(`${t.path}\u0000${t.parent}`) : undefined;
    if (parent && parent !== t) {
      let list = kids.get(parent);
      if (!list) kids.set(parent, (list = []));
      list.push(t);
    } else roots.push(t);
  }
  const out: { task: Task; depth: number }[] = [];
  const walk = (t: Task, depth: number) => {
    out.push({ task: t, depth });
    for (const k of kids.get(t) ?? []) if (depth < 6) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

export function TasksPane(props: { app: App; index: TaskIndex }) {
  const { app, index } = props;
  const saved = loadState();
  const [view, setView] = createSignal<ViewId>(saved.view);
  const [groupOverride, setGroupOverride] = createSignal(saved.group);
  const [sort, setSort] = createSignal(saved.sort);
  const [showDone, setShowDone] = createSignal(saved.showDone);
  const [query, setQuery] = createSignal('');
  const [closed, setClosed] = createSignal(new Set<string>());
  const [selected, setSelected] = createSignal(new Set<string>());
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [today, setToday] = createSignal(todayDay());
  const [ready, setReady] = createSignal(false);
  const [dropKey, setDropKey] = createSignal<string | null>(null);
  void index.ready.then(() => setReady(true));
  const timer = setInterval(() => setToday(todayDay()), 30_000);
  onCleanup(() => clearInterval(timer));
  createEffect(() => {
    const s: PaneState = { view: view(), group: groupOverride(), sort: sort(), showDone: showDone() };
    try { localStorage.setItem(PANE_STATE, JSON.stringify(s)); } catch { /* private mode */ }
  });
  const settings = createMemo(() => taskSettings(app));
  const group = () => groupOverride()[view()] ?? VIEWS.find((v) => v.id === view())!.group;

  const counts = createMemo(() => {
    index.version();
    const c: Record<ViewId, number> = { today: 0, upcoming: 0, overdue: 0, nodate: 0, all: 0 };
    const d = today();
    for (const t of index.all()) {
      if (!isOpen(t)) continue;
      c.all++;
      for (const v of ['today', 'upcoming', 'overdue', 'nodate'] as const) if (inView(v, t, d)) c[v]++;
    }
    return c;
  });

  const visible = createMemo(() => {
    index.version();
    const v = view(), d = today();
    const q = query().trim().toLowerCase();
    const out: Task[] = [];
    for (const t of index.all()) {
      if (!inView(v, t, d)) continue;
      if (v === 'all' && !showDone() && !isOpen(t)) continue;
      if (q && !t.description.toLowerCase().includes(q) && !t.path.toLowerCase().includes(q) && !t.tags.some((g) => g.includes(q))) continue;
      out.push(t);
    }
    return sort() === 'default' ? out.sort(defaultCompare) : sortTasks(out, [{ key: sort() as SortKey, reverse: false }]);
  });

  const rows = createMemo<Row[]>(() => {
    const d = today();
    const groups = groupTasks(visible(), group(), d);
    // Upcoming shows every day of the coming week, so a task can be dragged onto an empty day.
    if (view() === 'upcoming' && group() === 'due') {
      const have = new Set(groups.map((g) => g.key));
      for (let k = 1; k < 7; k++) if (!have.has(formatDay(d + k))) groups.push({ key: formatDay(d + k), title: dayLabel(d + k, d, true), tasks: [], day: d + k });
      groups.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    }
    if (view() === 'today' && group() === 'due' && !groups.some((g) => g.day === d)) groups.push({ key: formatDay(d), title: 'Today', tasks: [], day: d });
    const out: Row[] = [];
    const single = groups.length === 1 && group() === 'none';
    for (const g of groups) {
      const open = !closed().has(g.key);
      if (!single) out.push({ kind: 'head', key: g.key, title: g.title, count: g.tasks.length, open, day: g.day, clear: g.key === '~nodate' });
      if (!open && !single) continue;
      for (const { task, depth } of nest(g.tasks)) out.push({ kind: 'task', key: `${g.key}\u0001${keyOf(task)}`, task, depth });
    }
    return out;
  });
  const taskRows = createMemo(() => rows().filter((r): r is Extract<Row, { kind: 'task' }> => r.kind === 'task'));

  let list: VarListHandle | undefined;
  const selectedTasks = (): Task[] => {
    const sel = selected();
    const seen = new Set<string>();
    const out: Task[] = [];
    for (const r of taskRows()) {
      const k = keyOf(r.task);
      if ((sel.has(k) || (sel.size === 0 && cursor() === r.key)) && !seen.has(k)) {
        seen.add(k);
        out.push(r.task);
      }
    }
    return out;
  };
  const cursorTask = () => taskRows().find((r) => r.key === cursor())?.task;
  const moveCursor = (delta: number, extend: boolean) => {
    const rs = taskRows();
    if (!rs.length) return;
    let i = rs.findIndex((r) => r.key === cursor());
    i = i < 0 ? (delta > 0 ? 0 : rs.length - 1) : Math.max(0, Math.min(rs.length - 1, i + delta));
    const next = rs[i];
    if (extend) {
      const cur = cursorTask();
      setSelected((s) => new Set([...s, ...(cur ? [keyOf(cur)] : []), keyOf(next.task)]));
    } else setSelected(new Set<string>());
    setCursor(next.key);
    list?.scrollToIndex(rows().indexOf(next));
  };

  const open = (t: Task, e: MouseEvent | KeyboardEvent | null) => openFileFor(app, t.path, e, { state: { line: t.line } });
  const toggle = (ts: Task[]) => void toggleTasks(app, index, ts);
  const moveTo = (ts: Task[], day: number | null) => void reschedule(app, index, ts, day);
  const pickDate = (ts: Task[], anchor: HTMLElement | { x: number; y: number }) => {
    const first = ts[0];
    const rem = first?.reminder;
    const time = rem ? parseClock(rem.length > 10 ? rem.slice(11) : rem) ?? undefined : undefined;
    openDatePopover({
      anchor, today: today(), day: first?.due ?? first?.scheduled, time, repeat: first?.recurrence,
      label: ts.length > 1 ? `Date for ${ts.length} tasks` : 'Task date',
      onApply: (c) => void applyDate(ts, c),
    }, () => { if (anchor instanceof HTMLElement && anchor.isConnected) anchor.focus(); });
  };
  const applyDate = (ts: Task[], c: DateChoice) => {
    const format = settings().format;
    return editTasks(app, index, ts, (l) => {
      let out = l;
      if (c.day !== undefined) out = setField(out, 'due', c.day === null ? null : formatDay(c.day), { format });
      if (c.repeat !== undefined) out = setField(out, 'recurrence', c.repeat, { format });
      if (c.time !== undefined) out = setField(out, 'reminder', c.time === null ? null : formatClock(c.time), { format });
      return out;
    }).then((n) => { if (n && c.time != null) void import('./reminders/permission').then((m) => m.ensurePermission(app)); });
  };
  const statusMenu = (ts: Task[], anchor: HTMLElement | { x: number; y: number }) =>
    openStatusPopover(anchor, ts[0]?.status ?? ' ', (s) => void setStatusOf(app, index, ts, s));
  const rowMenu = (t: Task, e: MouseEvent) => {
    e.preventDefault();
    const ts = selected().has(keyOf(t)) ? selectedTasks() : [t];
    const d = today();
    const items: MenuItem[] = [
      { label: 'Open note', icon: 'file-text', onClick: () => open(t, null) },
      { type: 'separator' },
      { label: 'Due today', icon: 'calendar', onClick: () => moveTo(ts, d) },
      { label: 'Due tomorrow', icon: 'arrow-right', onClick: () => moveTo(ts, d + 1) },
      { label: 'Due next week', icon: 'calendar-days', onClick: () => moveTo(ts, weekStart(d) + 7) },
      { label: 'Pick a date…', icon: 'calendar', onClick: () => pickDate(ts, { x: e.clientX, y: e.clientY }) },
      { label: 'Remove date', icon: 'x', disabled: !ts.some((x) => x.due !== undefined), onClick: () => moveTo(ts, null) },
      { type: 'separator' },
      { label: 'Status', icon: 'circle', submenu: STATUSES.map((s) => ({ label: s.name, checked: ts.every((x) => x.status === s.char), onClick: () => void setStatusOf(app, index, ts, s.char) })) },
      { label: 'Priority', icon: 'flag', submenu: PRIORITIES.map((p) => ({ label: p[0].toUpperCase() + p.slice(1), checked: ts.every((x) => x.priority === p), onClick: () => void setFieldOf(app, index, ts, 'priority', p === 'none' ? null : p) })) },
    ];
    app.ui.menu(items, e);
  };

  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const ts = () => selectedTasks();
    const d = today();
    const k = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'ArrowDown' || k === 'j') { handled(); moveCursor(1, e.shiftKey); return; }
    if (k === 'ArrowUp' || k === 'k') { handled(); moveCursor(-1, e.shiftKey); return; }
    if (k === 'Escape' && (selected().size || cursor())) { handled(); setSelected(new Set<string>()); return; }
    if ((k === 'a' && isMod(e))) { handled(); setSelected(new Set(taskRows().map((r) => keyOf(r.task)))); return; }
    const list0 = ts();
    if (!list0.length) return;
    const rowEl = () => document.querySelector<HTMLElement>(`.tk-row[data-key="${CSS.escape(cursor() ?? '')}"]`) ?? (e.currentTarget as HTMLElement);
    if (k === 'Enter') { handled(); open(list0[0], e); }
    else if (k === ' ' || k === 'x') { handled(); toggle(list0); }
    else if (k === 't') { handled(); moveTo(list0, d); }
    else if (k === 'm') { handled(); moveTo(list0, d + 1); }
    else if (k === 'w') { handled(); moveTo(list0, weekStart(d) + 7); }
    else if (k === 'Backspace' || k === 'Delete') { handled(); moveTo(list0, null); }
    else if (k === 'd') { handled(); pickDate(list0, rowEl()); }
    else if (k === 's') { handled(); statusMenu(list0, rowEl()); }
    else if (/^[1-4]$/.test(k) && !isMod(e)) {
      handled();
      const p: Priority[] = ['high', 'medium', 'low', 'none'];
      void setFieldOf(app, index, list0, 'priority', p[+k - 1] === 'none' ? null : p[+k - 1]);
    }
  };

  const optionsMenu = (e: MouseEvent) => {
    const g = group();
    const groupItems: [GroupKey, string][] = [['due', 'Date'], ['file', 'Note'], ['folder', 'Folder'], ['tag', 'Tag'], ['priority', 'Priority'], ['status', 'Status'], ['none', 'None']];
    const sortItems: [SortKey | 'default', string][] = [['default', 'Date, then priority'], ['priority', 'Priority'], ['file', 'Note'], ['text', 'Text'], ['created', 'Created']];
    const s = settings();
    app.ui.menu([
      { label: 'Group by', icon: 'layers', submenu: groupItems.map(([k, l]) => ({ label: l, checked: g === k, onClick: () => setGroupOverride((o) => ({ ...o, [view()]: k })) })) },
      { label: 'Sort by', icon: 'arrow-down-up', submenu: sortItems.map(([k, l]) => ({ label: l, checked: sort() === k, onClick: () => setSort(k) })) },
      { label: 'Show done tasks in All', checked: showDone(), onClick: () => setShowDone(!showDone()) },
      { type: 'separator' },
      { label: 'Add done date when checked', checked: s.stampDone, onClick: () => setTaskSettings(app, { stampDone: !s.stampDone }) },
      { label: 'Task settings…', icon: 'settings', onClick: () => app.ui.openSettings('tasks') },
    ], e);
  };

  const dragData = (t: Task) => (selected().has(keyOf(t)) ? selectedTasks() : [t]);
  let dragging: Task[] = [];
  const dropOn = (key: string, day: number | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragging.length) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      setDropKey(key);
    },
    onDragLeave: () => setDropKey((k) => (k === key ? null : k)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropKey(null);
      if (dragging.length) moveTo(dragging, day);
      dragging = [];
    },
  });

  return (
    <div class="tasks-pane tk-pane" classList={{ 'is-dragging': !!dropKey() }}>
      <div class="tk-views" role="tablist" aria-label="Task views" ref={(el) => {
        const sync = () => el.classList.toggle('is-clipped', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
        const ro = new ResizeObserver(sync);
        ro.observe(el);
        el.addEventListener('scroll', sync, { passive: true });
        onCleanup(() => ro.disconnect());
      }}>
        <For each={VIEWS}>{(v) => {
          const drop = v.id === 'today' ? dropOn('tab:today', today()) : v.id === 'nodate' ? dropOn('tab:nodate', null) : null;
          return (
            <button type="button" role="tab" class="tk-view" classList={{ 'is-drop': dropKey() === `tab:${v.id}` }} aria-selected={view() === v.id} data-view={v.id}
              onClick={(e) => { setView(v.id); setSelected(new Set<string>()); setCursor(null); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}
              onDragOver={drop?.onDragOver} onDragLeave={drop?.onDragLeave} onDrop={drop?.onDrop}>
              <span class="tk-view-label">{v.label}</span>
              <Show when={ready() && v.id !== 'all'}><span class="tk-view-count" classList={{ 'is-alert': v.id === 'overdue' && counts().overdue > 0 }}>{counts()[v.id]}</span></Show>
            </button>
          );
        }}</For>
      </div>
      <div class="ps-toolbar tk-toolbar">
        <FilterBox value={query()} onInput={setQuery} placeholder="Filter tasks" />
        <IconButton icon="sliders-horizontal" label="View options" onClick={optionsMenu} />
      </div>
      <Show when={ready()} fallback={<div class="tk-loading" aria-busy="true" />}>
        <Show when={rows().some((r) => r.kind === 'task') || (view() === 'upcoming' && !query())} fallback={
          <EmptyState icon="list-checks" title={query() ? 'No matching tasks' : view() === 'today' ? 'Nothing due today' : view() === 'overdue' ? 'Nothing overdue' : 'No tasks here'}>
            <Show when={!query() && view() === 'today'}>{counts().upcoming ? `${counts().upcoming} coming up later.` : 'Add a date to a task with @ in a note.'}</Show>
          </EmptyState>
        }>
          <VarList items={rows()} heightOf={(r) => (r.kind === 'head' ? 30 : hasMeta(r.task, group() !== 'file', index) ? 46 : 32)} class="tasks-list tk-list" aria-label="Tasks"
            tabIndex={0} onKeyDown={onKey} ref={(h) => (list = h)}>
            {(r) => r.kind === 'head'
              ? (
                <div class="tk-head" classList={{ 'is-drop': dropKey() === r.key, 'is-day': r.day !== undefined }} {...(r.day !== undefined ? dropOn(r.key, r.day) : r.clear ? dropOn(r.key, null) : {})}>
                  <SectionHeader title={r.title} count={r.count} open={r.open} onToggle={() => setClosed((s) => { const n = new Set(s); if (!n.delete(r.key)) n.add(r.key); return n; })} />
                </div>
              )
              : <TaskRow app={app} index={index} row={r} today={today()} cursor={cursor() === r.key} selected={selected().has(keyOf(r.task))} showFile={group() !== 'file'}
                onClick={(e) => {
                  if (isMod(e) || e.shiftKey) {
                    e.preventDefault();
                    setSelected((s) => { const n = new Set(s); const k = keyOf(r.task); if (!n.delete(k)) n.add(k); return n; });
                    setCursor(r.key);
                  } else {
                    setSelected(new Set<string>());
                    setCursor(r.key);
                    open(r.task, e);
                  }
                }}
                onToggle={() => toggle(selected().has(keyOf(r.task)) && selected().size > 1 ? selectedTasks() : [r.task])}
                onDate={(el) => pickDate(selected().has(keyOf(r.task)) ? selectedTasks() : [r.task], el)}
                onStatus={(el) => statusMenu([r.task], el)}
                onMenu={(e) => rowMenu(r.task, e)}
                onDragStart={(e) => { dragging = dragData(r.task); e.dataTransfer?.setData('text/plain', dragging.map((t) => t.description).join('\n')); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => { dragging = []; setDropKey(null); }} />}
          </VarList>
        </Show>
      </Show>
      <Show when={selected().size > 1}>
        <div class="tk-bulk" role="toolbar" aria-label="Selected tasks">
          <span class="tk-bulk-count">{selected().size} selected</span>
          <button type="button" onClick={() => toggle(selectedTasks())}>Done</button>
          <button type="button" onClick={() => moveTo(selectedTasks(), today())}>Today</button>
          <button type="button" onClick={() => moveTo(selectedTasks(), today() + 1)}>Tomorrow</button>
          <button type="button" onClick={(e) => pickDate(selectedTasks(), e.currentTarget)}>Date…</button>
          <IconButton icon="x" label="Clear selection" size={14} onClick={() => setSelected(new Set<string>())} />
        </div>
      </Show>
    </div>
  );
}

function hasMeta(t: Task, showFile: boolean, index: TaskIndex): boolean {
  return showFile || !!(t.recurrence || t.reminder || t.dependsOn?.length) || index.children(t).total > 0;
}

export function TaskRow(props: {
  app: App;
  index: TaskIndex;
  row: { kind: 'task'; key: string; task: Task; depth: number };
  today: number;
  cursor: boolean;
  selected: boolean;
  showFile: boolean;
  onClick: (e: MouseEvent) => void;
  onToggle: () => void;
  onDate: (el: HTMLElement) => void;
  onStatus: (el: HTMLElement) => void;
  onMenu: (e: MouseEvent) => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const t = props.row.task;
  const day = t.due ?? t.scheduled;
  const rule = t.recurrence ? parseRule(t.recurrence) : null;
  const kids = props.index.children(t);
  const blocked = props.index.blocked(t);
  const name = t.path.slice(t.path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
  const reminder = t.reminder ? (t.reminder.length > 10 ? t.reminder.slice(11) : t.reminder.length === 5 || t.reminder.length === 4 ? t.reminder : '') : '';
  return (
    <div class="tk-row tasks-row" classList={{ 'is-done': isClosed(t.status), 'is-cursor': props.cursor, 'is-selected': props.selected, 'is-blocked': blocked }}
      role="option" aria-selected={props.selected || props.cursor} data-key={props.row.key} data-path={t.path} data-line={t.line} data-priority={t.priority}
      style={{ '--tk-depth': props.row.depth }} draggable={true} onDragStart={props.onDragStart} onDragEnd={props.onDragEnd} onContextMenu={props.onMenu}>
      <input type="checkbox" class="task-list-item-checkbox tk-check tasks-check" data-task={t.status} checked={t.status !== ' '} tabIndex={-1}
        aria-label={isClosed(t.status) ? 'Mark not done' : 'Mark done'}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); props.onToggle(); }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); props.onStatus(e.currentTarget); }} />
      <button type="button" class="tk-main tasks-text" tabIndex={-1} onClick={(e) => props.onClick(e)}>
        <span class="tk-title">{t.description}</span>
        <span class="tk-meta">
          <Show when={props.showFile}><span class="tk-file">{name}</span></Show>
          <Show when={rule || t.recurrence}><span class="tk-meta-item tk-repeat" title={t.recurrence}><RepeatGlyph />{rule ? ruleLabel(rule) : t.recurrence}</span></Show>
          <Show when={reminder}><span class="tk-meta-item tk-remind" title="Reminder"><BellGlyph />{reminder}</span></Show>
          <Show when={kids.total}><span class="tk-meta-item tk-kids" title="Subtasks done">{kids.closed}/{kids.total}</span></Show>
          <Show when={blocked}><span class="tk-meta-item tk-blocked" title="Waits for another task">Blocked</span></Show>
        </span>
      </button>
      <button type="button" class="tk-when tasks-due" tabIndex={-1} classList={{ 'is-empty': day === undefined, 'is-overdue': day !== undefined && day < props.today && !isClosed(t.status), 'is-today': day === props.today, 'is-scheduled': t.due === undefined && t.scheduled !== undefined }}
        aria-label={day !== undefined ? `${t.due !== undefined ? 'Due' : 'Scheduled'} ${dayLabel(day, props.today, true)}, change date` : 'Set date'}
        onClick={(e) => { e.stopPropagation(); props.onDate(e.currentTarget); }}>
        {day !== undefined ? dayLabel(day, props.today) : <CalendarGlyph />}
      </button>
    </div>
  );
}

export const RepeatGlyph = () => (
  <svg class="tk-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6.5A4.5 4.5 0 0 1 11.6 4.6L13 6M13 2.5V6H9.5M13 9.5A4.5 4.5 0 0 1 4.4 11.4L3 10M3 13.5V10h3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
);
export const BellGlyph = () => (
  <svg class="tk-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 11V7.2a3.5 3.5 0 0 1 7 0V11l1 1.2h-9zM6.8 13.6a1.3 1.3 0 0 0 2.4 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
);
export const CalendarGlyph = () => (
  <svg class="tk-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10v8.5H3zM3 7h10M5.5 3v3M10.5 3v3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /></svg>
);
