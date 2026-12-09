import type { App } from '@/core/app';
import { formatDay, todayDay } from './model/days';
import { parseLine, setField, type FieldKey } from './model/fields';
import { setTaskStatus, type CompleteOptions, type StatusResult, type Task } from './model/task';
import { taskSettings } from './settings';
import type { TaskIndex } from './taskIndex';

export interface ExpectedTask {
  status: string;
  text: string;
}

const SEARCH_RADIUS = 50;

/**
 * The line that holds the expected task: the indexed line if it still matches, else the one
 * matching task within SEARCH_RADIUS lines. -1 when none or several match, since the index can lag.
 */
export function locateTaskLine(lines: string[], line: number, expected: ExpectedTask): number {
  const want = expected.text.trim();
  const matches = (i: number) => {
    const p = parseLine(lines[i]);
    return !!p && p.status === expected.status && lines[i].slice(p.bodyFrom, p.bodyTo).trim() === want;
  };
  if (line < lines.length && matches(line)) return line;
  let found = -1;
  for (let i = Math.max(0, line - SEARCH_RADIUS); i < Math.min(lines.length, line + SEARCH_RADIUS + 1); i++) {
    if (!matches(i)) continue;
    if (found !== -1) return -1;
    found = i;
  }
  return found;
}

export function completeOptions(app: App, today = todayDay()): CompleteOptions {
  const s = taskSettings(app);
  return { today, format: s.format, stamp: s.stampDone, placement: s.placement, skipPast: s.skipPast };
}

type LineEdit = (line: string) => StatusResult | string;

const queues = new WeakMap<App, Map<string, Promise<unknown>>>();

/** Runs file edits one after another per note, so a quick second edit sees the first one's result. */
function enqueue<T>(app: App, path: string, fn: () => Promise<T>): Promise<T> {
  let q = queues.get(app);
  if (!q) queues.set(app, (q = new Map()));
  const prev = q.get(path) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  q.set(path, next);
  void next.finally(() => {
    if (q!.get(path) === next) q!.delete(path);
  });
  return next;
}

/** What the edit does to the task's text, computed on a stand-in line for the optimistic view. */
function preview(t: Task, edit: LineEdit): { status: string; text: string } | null {
  const fake = `- [${t.status}] ${t.text}`;
  const r = edit(fake);
  const line = typeof r === 'string' ? r : r.lines[r.self];
  const p = parseLine(line);
  return p ? { status: p.status, text: line.slice(p.bodyFrom, p.bodyTo) } : null;
}

/**
 * Applies `edit` to each task's line: one optimistic index update, then one write per note. A
 * StatusResult may replace a line with several (a repeating task's next occurrence). Resolves to
 * the number of tasks written; tasks that moved or changed in the file are skipped with a notice.
 */
export async function editTasks(app: App, index: TaskIndex | null, tasks: Task[], edit: LineEdit): Promise<number> {
  const byPath = new Map<string, Task[]>();
  for (const t of tasks) {
    let list = byPath.get(t.path);
    if (!list) byPath.set(t.path, (list = []));
    list.push(t);
  }
  let written = 0, missed = 0;
  const badRules = new Set<string>();
  await Promise.all([...byPath].map(([path, list]) => {
    const expected = list.map((t) => ({ t, exp: { status: t.status, text: t.text } }));
    if (index) {
      const patches: { line: number; status: string; text: string }[] = [];
      for (const t of list) {
        const p = preview(t, edit);
        if (p) patches.push({ line: t.line, ...p });
      }
      index.patch(path, patches);
    }
    return enqueue(app, path, () => app.vault.process(path, (text) => {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      const targets: { at: number; t: Task }[] = [];
      for (const { t, exp } of expected) {
        const at = locateTaskLine(lines, t.line, exp);
        if (at === -1) missed++;
        else targets.push({ at, t });
      }
      // Bottom up, so inserted lines do not shift the ones still to edit.
      targets.sort((a, b) => b.at - a.at);
      for (const { at } of targets) {
        const r = edit(lines[at]);
        const out = typeof r === 'string' ? { lines: [r], self: 0 } : r;
        if (typeof r !== 'string' && r.badRule) badRules.add(r.badRule);
        lines.splice(at, 1, ...out.lines);
        written++;
      }
      return targets.length ? lines.join(eol) : text;
    })).catch((err) => {
      console.error('tasks: write failed', err);
      app.ui.notice(`Could not save the task: ${(err as Error).message}`, { kind: 'error' });
    });
  }));
  if (missed) app.ui.notice(missed === 1 ? 'A task changed in its note before the edit was saved. Try again.' : `${missed} tasks changed in their notes before the edit was saved. Try again.`, { kind: 'error' });
  for (const rule of badRules) app.ui.notice(`Could not read the repeat rule "${rule}", so no next task was added.`, { kind: 'error' });
  return written;
}

export function setStatusOf(app: App, index: TaskIndex | null, tasks: Task[], status: string): Promise<number> {
  const opts = completeOptions(app);
  return editTasks(app, index, tasks, (l) => setTaskStatus(l, status, opts));
}

/** Toggles each task: open ones complete, closed ones reopen. */
export function toggleTasks(app: App, index: TaskIndex | null, tasks: Task[]): Promise<number> {
  const opts = completeOptions(app);
  return editTasks(app, index, tasks, (l) => {
    const p = parseLine(l);
    const closed = p && (p.status === 'x' || p.status === 'X' || p.status === '-');
    return setTaskStatus(l, closed ? ' ' : 'x', opts);
  });
}

export function setFieldOf(app: App, index: TaskIndex | null, tasks: Task[], key: FieldKey, value: string | null): Promise<number> {
  const format = taskSettings(app).format;
  return editTasks(app, index, tasks, (l) => setField(l, key, value, { format }));
}

/** Moves the due date (or the scheduled date of a task scheduled without a due date) to `day`. */
export function reschedule(app: App, index: TaskIndex | null, tasks: Task[], day: number | null): Promise<number> {
  const format = taskSettings(app).format;
  const value = day === null ? null : formatDay(day);
  return editTasks(app, index, tasks, (l) => {
    const p = parseLine(l);
    const hasScheduledOnly = p && !p.tokens.some((t) => t.key === 'due') && p.tokens.some((t) => t.key === 'scheduled');
    return setField(l, hasScheduledOnly ? 'scheduled' : 'due', value, { format });
  });
}
