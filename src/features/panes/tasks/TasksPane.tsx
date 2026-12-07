import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { FileCache } from '@/core/metadata/types';
import { EmptyState, FilterBox, PaneToolbar, SectionHeader, useMetadataVersion } from '../shared/common';
import { VarList } from '../shared/VarList';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { bucketTask, dayKey, displayTaskText, parseTaskDates, relativeDueLabel, toggleTaskLine, setTaskDue, type TaskBucket, type TaskDateKind } from './taskParser';
import { doneStamp, openDuePicker, rewriteTaskLine, taskSettings } from './taskActions';
import './tasks.css';

interface Row {
  path: string;
  line: number;
  status: string;
  done: boolean;
  text: string;
  label: string;
  dates: Partial<Record<TaskDateKind, string>>;
}
type Item = { kind: 'head'; id: string; title: string; count: number; open: boolean } | { kind: 'task'; row: Row };

const SECTIONS: Array<[TaskBucket, string]> = [
  ['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['later', 'Later'], ['nodate', 'No date'], ['done', 'Done'],
];
const DONE = new Set(['x', 'X', '-']);
// Rows per cache object, so a metadata change only re-reads the files whose cache the index replaced.
const perFile = new WeakMap<FileCache, Row[]>();

function rowsOf(app: App, path: string): Row[] {
  const p = app.metadata.getCache(path);
  if (!p || p.tasks.length === 0) return [];
  let rows = perFile.get(p);
  if (!rows) {
    // Empty tasks (template placeholders such as `- [ ] `) would render as blank rows.
    rows = p.tasks.map((t) => ({
      path, line: t.pos.line, status: t.status, done: DONE.has(t.status), text: t.text,
      label: displayTaskText(t.text), dates: parseTaskDates(t.text),
    })).filter((r) => r.label !== '');
    perFile.set(p, rows);
  }
  return rows;
}

export function TasksPane(props: { app: App }) {
  const app = props.app;
  const version = useMetadataVersion(app);
  const [query, setQuery] = createSignal('');
  const [groupBy, setGroupBy] = createSignal<'date' | 'file'>('date');
  const [closed, setClosed] = createSignal(new Set<string>(['done']));
  const [stamp, setStamp] = createSignal(taskSettings(app).stampDone);
  const [today, setToday] = createSignal(dayKey(new Date()));
  const timer = setInterval(() => setToday(dayKey(new Date())), 60_000);
  onCleanup(() => clearInterval(timer));

  const all = createMemo(() => {
    version();
    const out: Row[] = [];
    for (const f of app.vault.markdownFiles()) out.push(...rowsOf(app, f.path));
    return out;
  });
  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    return q ? all().filter((r) => r.text.toLowerCase().includes(q) || r.path.toLowerCase().includes(q)) : all();
  });
  const items = createMemo<Item[]>(() => {
    const groups = new Map<string, { title: string; rows: Row[] }>();
    if (groupBy() === 'date') for (const [id, title] of SECTIONS) groups.set(id, { title, rows: [] });
    for (const r of filtered()) {
      const id = groupBy() === 'date' ? bucketTask(r, today()) : r.path;
      if (!groups.has(id)) groups.set(id, { title: r.path.replace(/\.md$/, ''), rows: [] });
      groups.get(id)!.rows.push(r);
    }
    const out: Item[] = [];
    for (const [id, g] of groups) {
      if (g.rows.length === 0) continue;
      const open = !closed().has(id);
      out.push({ kind: 'head', id, title: g.title, count: g.rows.length, open });
      if (!open) continue;
      if (groupBy() === 'date') g.rows.sort((a, b) => (a.dates.due ?? a.dates.scheduled ?? '').localeCompare(b.dates.due ?? b.dates.scheduled ?? ''));
      for (const row of g.rows) out.push({ kind: 'task', row });
    }
    return out;
  });
  const toggleSection = (id: string) => setClosed((s) => {
    const n = new Set(s);
    if (!n.delete(id)) n.add(id);
    return n;
  });
  const setStampDone = (on: boolean) => {
    setStamp(on);
    app.settings.setData('tasks', { ...taskSettings(app), stampDone: on });
  };
  const viewMenu = (e: MouseEvent) => app.ui.menu([
    { label: 'Group by date', checked: groupBy() === 'date', onClick: () => setGroupBy('date') },
    { label: 'Group by file', checked: groupBy() === 'file', onClick: () => setGroupBy('file') },
    { label: 'Add done date when checked', checked: stamp(), onClick: () => setStampDone(!stamp()) },
  ], e);
  const open = (r: Row) => void app.workspace.openFile(r.path, { state: { line: r.line } });

  return (
    <div class="tasks-pane">
      <PaneToolbar>
        <FilterBox value={query()} onInput={setQuery} placeholder="Filter tasks" />
        <IconButton icon="sliders-horizontal" label="View options" onClick={viewMenu} />
      </PaneToolbar>
      <Show when={items().length > 0} fallback={<EmptyState icon="list-checks" title={query() ? 'No matching tasks' : 'No tasks'} />}>
        <VarList items={items()} heightOf={(it) => (it.kind === 'head' ? 30 : 28)} class="tasks-list" aria-label="Tasks">
          {(it) => it.kind === 'head'
            ? <SectionHeader title={it.title} count={it.count} open={it.open} onToggle={() => toggleSection(it.id)} />
            : <TaskRow app={app} row={it.row} today={today()} onOpen={open} />}
        </VarList>
      </Show>
    </div>
  );
}

function TaskRow(props: { app: App; row: Row; today: string; onOpen: (r: Row) => void }) {
  const r = props.row;
  return (
    <div class="tasks-row" classList={{ 'is-done': r.done }} data-path={r.path} data-line={r.line}>
      <input type="checkbox" class="tasks-check" checked={r.done} aria-label={r.done ? 'Mark not done' : 'Mark done'}
        onChange={() => void rewriteTaskLine(props.app, r.path, r.line, r, (l) => toggleTaskLine(l, doneStamp(props.app)))} />
      <button type="button" class="tasks-text" onClick={() => props.onOpen(r)}>{r.label}</button>
      <button type="button" class="tasks-due" classList={{ 'is-empty': !r.dates.due }}
        aria-label={r.dates.due ? `Due ${r.dates.due}, change date` : 'Set due date'}
        onClick={(e) => {
          const btn = e.currentTarget;
          openDuePicker(props.app, btn, r.dates.due ?? null,
            (date) => void rewriteTaskLine(props.app, r.path, r.line, r, (l) => setTaskDue(l, date)),
            () => { if (btn.isConnected) btn.focus(); });
        }}>
        {r.dates.due ? relativeDueLabel(r.dates.due, props.today) : <Icon name="calendar" />}
      </button>
    </div>
  );
}
