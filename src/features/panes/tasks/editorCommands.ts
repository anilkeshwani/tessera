import type { EditorView } from '@codemirror/view';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import { formatClock, formatDay, parseClock, parseDay, todayDay } from './model/days';
import { parseLine, setField } from './model/fields';
import { setTaskStatus } from './model/task';
import { isClosed } from './model/status';
import { completeOptions } from './actions';
import { taskSettings } from './settings';
import type { TaskIndex } from './taskIndex';
import type { DateChoice } from './ui/popovers';

/** The task line under the cursor of the active note editor. */
export function cursorTask(app: App): { cm: EditorView; number: number; text: string } | null {
  const cm = app.workspace.activeEditor()?.cm;
  if (!cm) return null;
  const line = cm.state.doc.lineAt(cm.state.selection.main.head);
  return parseLine(line.text) ? { cm, number: line.number, text: line.text } : null;
}

/**
 * Replaces line `number` with `lines` only while it still holds `text`, so a popover that stayed open
 * while the user edited elsewhere cannot overwrite the wrong line. One transaction, so one undo step.
 */
export function replaceLine(cm: EditorView, target: { number: number; text: string }, lines: string[], userEvent = 'input.tasks'): boolean {
  if (!cm.dom.isConnected || target.number > cm.state.doc.lines) return false;
  const line = cm.state.doc.line(target.number);
  if (line.text !== target.text) return false;
  const insert = lines.join(cm.state.lineBreak);
  if (insert === line.text) return true;
  cm.dispatch({ changes: { from: line.from, to: line.to, insert }, userEvent });
  target.text = lines[lines.length - 1];
  return true;
}

/** The line with a date choice applied: due date, reminder time and repeat rule. */
export function applyDateChoice(line: string, c: DateChoice, format: 'emoji' | 'dataview', key: 'due' | 'scheduled' | 'start' = 'due'): string {
  let out = line;
  if (c.day !== undefined) out = setField(out, key, c.day === null ? null : formatDay(c.day), { format });
  if (c.repeat !== undefined) out = setField(out, 'recurrence', c.repeat, { format });
  if (c.time !== undefined) {
    const tok = parseLine(out)?.tokens.find((t) => t.key === 'reminder');
    let value = c.time === null ? null : formatClock(c.time);
    // A reminder written with a date keeps that date; only its time changes.
    if (value !== null && tok && tok.value.length >= 10) value = `${tok.value.slice(0, 10)} ${value}`;
    if (tok?.format === 'reminder') {
      // Tessera reads the "(@date time)" form but does not write it, so it becomes a reminder field.
      out = setField(out, 'reminder', null);
      if (value !== null) out = setField(out, 'reminder', value, { format });
    } else if (!tok || tok.value !== value) out = setField(out, 'reminder', value, { format });
  }
  return out;
}

function coordsOf(cm: EditorView, pos: number): { x: number; y: number } | HTMLElement {
  const r = cm.coordsAtPos(pos);
  return r ? { x: r.left, y: r.bottom } : cm.dom;
}

/** Opens the task date popover for the task on line `number`. */
export function editDatesAt(app: App, cm: EditorView, number: number, key: 'due' | 'scheduled' | 'start' = 'due', anchor?: HTMLElement | { x: number; y: number }): void {
  const target = { number, text: cm.state.doc.line(number).text };
  const p = parseLine(target.text);
  if (!p) return;
  const val = (k: string) => p.tokens.find((t) => t.key === k)?.value;
  const day = val(key) ? parseDay(val(key)!) ?? undefined : undefined;
  const rem = val('reminder');
  const time = rem ? parseClock(rem.length > 10 ? rem.slice(11) : rem) ?? undefined : undefined;
  void import('./ui/popovers').then(({ openDatePopover }) => openDatePopover({
    anchor: anchor ?? coordsOf(cm, cm.state.doc.line(number).to),
    today: todayDay(), day, time, repeat: val('recurrence'),
    label: key === 'due' ? 'Due date' : key === 'scheduled' ? 'Scheduled date' : 'Start date',
    onApply: (c) => {
      const next = applyDateChoice(target.text, c, taskSettings(app).format, key);
      if (!replaceLine(cm, target, [next])) app.ui.notice('The task line changed while the date picker was open.', { kind: 'error' });
      else if (c.time != null) void import('./reminders/permission').then((m) => m.ensurePermission(app));
    },
  }, () => { if (cm.dom.isConnected) cm.focus(); }));
}

export function editStatusAt(app: App, cm: EditorView, number: number, anchor?: HTMLElement | { x: number; y: number }): void {
  const target = { number, text: cm.state.doc.line(number).text };
  const p = parseLine(target.text);
  if (!p) return;
  void import('./ui/popovers').then(({ openStatusPopover }) => openStatusPopover(anchor ?? coordsOf(cm, cm.state.doc.line(number).from + p.statusAt), p.status, (s) => {
    const r = setTaskStatus(target.text, s, completeOptions(app));
    if (!replaceLine(cm, target, r.lines)) app.ui.notice('The task line changed while the menu was open.', { kind: 'error' });
  }, () => { if (cm.dom.isConnected) cm.focus(); }));
}

/** Completes or reopens the task on the cursor line, writing a repeating task's next occurrence. */
export function toggleAtCursor(app: App): boolean {
  const at = cursorTask(app);
  if (!at) return false;
  const p = parseLine(at.text)!;
  const r = setTaskStatus(at.text, isClosed(p.status) ? ' ' : 'x', completeOptions(app));
  replaceLine(at.cm, at, r.lines, 'input.toggle.tasks');
  if (r.badRule) app.ui.notice(`Could not read the repeat rule "${r.badRule}", so no next task was added.`, { kind: 'error' });
  return true;
}

export function editorTaskCommands(app: App, _index: TaskIndex) {
  const setDue: Command = {
    id: 'tasks:set-due', name: 'Tasks: set due date on current line', icon: 'calendar',
    run: () => {
      const at = cursorTask(app);
      if (at) editDatesAt(app, at.cm, at.number);
    },
  };
  const toggle: Command = { id: 'tasks:toggle-done', name: 'Tasks: toggle done', icon: 'check', run: () => { toggleAtCursor(app); } };
  const onTask = (fn: (at: NonNullable<ReturnType<typeof cursorTask>>) => void): Command['check'] => (checking) => {
    const at = cursorTask(app);
    if (!at) return false;
    if (!checking) fn(at);
    return true;
  };
  const extra: Command[] = [
    { id: 'tasks:set-scheduled', name: 'Tasks: set scheduled date on current line', icon: 'calendar', check: onTask((at) => editDatesAt(app, at.cm, at.number, 'scheduled')) },
    { id: 'tasks:set-status', name: 'Tasks: set status of current task', icon: 'circle', check: onTask((at) => editStatusAt(app, at.cm, at.number)) },
    {
      id: 'tasks:cycle-priority', name: 'Tasks: cycle priority of current task', icon: 'flag',
      check: onTask((at) => {
        const p = parseLine(at.text)!;
        const cur = p.tokens.find((t) => t.key === 'priority')?.value ?? 'none';
        const order = ['none', 'low', 'medium', 'high', 'highest'];
        const next = order[(order.indexOf(cur) + 1) % order.length];
        replaceLine(at.cm, at, [setField(at.text, 'priority', next === 'none' ? null : next, { format: taskSettings(app).format })]);
      }),
    },
    {
      id: 'tasks:insert-query', name: 'Tasks: insert task list block', icon: 'list-checks',
      check: (checking) => {
        const cm = app.workspace.activeEditor()?.cm;
        if (!cm) return false;
        if (!checking) {
          const block = '```tasks\nnot done\ndue before next week\ngroup by due\n```\n';
          const pos = cm.state.selection.main.head;
          const line = cm.state.doc.lineAt(pos);
          const prefix = line.text.trim() ? cm.state.lineBreak : '';
          cm.dispatch({ changes: { from: line.to, insert: prefix + block }, selection: { anchor: line.to + prefix.length + 9 }, userEvent: 'input' });
          cm.focus();
        }
        return true;
      },
    },
  ];
  return { setDue, toggle, extra };
}
