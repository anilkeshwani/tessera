import type { App } from '@/core/app';
import { formatDay, parseDay, todayDay } from './model/days';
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
  return { today, format: s.format, stamp: s.stampDone, stampPlain: s.stampPlain, placement: s.placement, skipPast: s.skipPast };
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

/** Lines without their endings, and each line's own ending ("" for a last line without one). */
function splitLines(text: string): { lines: string[]; eols: string[] } {
  const parts = text.split(/(\r?\n)/);
  const lines: string[] = [], eols: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i]);
    eols.push(parts[i + 1] ?? '');
  }
  return { lines, eols };
}

interface EditorLike {
  cm: { state: { doc: { toString(): string; length: number } }; dispatch(spec: { changes: { from: number; to: number; insert: string }; userEvent: string }): void };
}

/**
 * Writes one note. A note open in an editor is changed through the editor, so unsaved typing and
 * undo history stay intact and the editor saves it. Otherwise the file is read, edited, and written
 * only if it still holds what was read; a save in between makes it try again.
 */
async function writeNote<R extends { text: string }>(app: App, path: string, transform: (text: string) => R, commit: (r: R) => void): Promise<void> {
  const editor = app.workspace?.leavesForFile?.(path).find((leaf) => leaf.editor)?.editor as EditorLike | undefined;
  if (editor) {
    const before = editor.cm.state.doc.toString();
    const r = transform(before);
    commit(r);
    if (r.text === before) return;
    // One change spanning what differs keeps the cursor and folds elsewhere in place.
    let a = 0, b = before.length, c = r.text.length;
    while (a < b && a < c && before[a] === r.text[a]) a++;
    while (b > a && c > a && before[b - 1] === r.text[c - 1]) { b--; c--; }
    editor.cm.dispatch({ changes: { from: a, to: b, insert: r.text.slice(a, c) }, userEvent: 'input.tasks' });
    return;
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const text = await app.vault.read(path);
    const r = transform(text);
    if (r.text === text) return commit(r);
    if ((await app.vault.read(path)) !== text) continue;
    await app.vault.modify(path, r.text);
    return commit(r);
  }
  throw new Error('the note kept changing while saving');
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
    const transform = (text: string) => {
      const { lines, eols } = splitLines(text);
      let n = 0, lost = 0;
      const rules: string[] = [];
      const targets: { at: number; t: Task }[] = [];
      for (const { t, exp } of expected) {
        const at = locateTaskLine(lines, t.line, exp);
        if (at === -1) lost++;
        else targets.push({ at, t });
      }
      // Bottom up, so inserted lines do not shift the ones still to edit.
      targets.sort((a, b) => b.at - a.at);
      for (const { at } of targets) {
        const r = edit(lines[at]);
        const out = typeof r === 'string' ? { lines: [r], self: 0 } : r;
        if (typeof r !== 'string' && r.badRule) rules.push(r.badRule);
        // New lines take the ending of the line they replace, so other lines keep their bytes.
        const end = eols[at], sep = end || eols[at - 1] || '\n';
        lines.splice(at, 1, ...out.lines);
        eols.splice(at, 1, ...out.lines.map((_, k) => (k === out.lines.length - 1 ? end : sep)));
        n++;
      }
      return { text: targets.length ? lines.map((l, i) => l + eols[i]).join('') : text, n, lost, rules };
    };
    const commit = (r: ReturnType<typeof transform>) => {
      written += r.n;
      missed += r.lost;
      for (const b of r.rules) badRules.add(b);
    };
    return enqueue(app, path, () => writeNote(app, path, transform, commit)).catch((err) => {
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
    const key = hasScheduledOnly ? 'scheduled' : 'due';
    let out = setField(l, key, value, { format });
    // A reminder with its own date moves with the task and keeps its distance from it.
    const old = p?.tokens.find((t) => t.key === key)?.value;
    const rem = p?.tokens.find((t) => t.key === 'reminder' && t.format !== 'reminder')?.value;
    const from = old ? parseDay(old) : null, remDay = rem && rem.length >= 10 ? parseDay(rem.slice(0, 10)) : null;
    if (day !== null && from !== null && remDay !== null) out = setField(out, 'reminder', formatDay(remDay + day - from) + rem!.slice(10));
    return out;
  });
}
