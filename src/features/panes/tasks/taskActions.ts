import { render } from 'solid-js/web';
import { createComponent } from 'solid-js';
import type { EditorView } from '@codemirror/view';
import type { App } from '@/core/app';
import type { Anchor } from '@/features/bases/ui/Popover';
import { dayKey, parseTaskLine, setTaskDue, toggleTaskLine } from './taskParser';

export interface TaskSettings { stampDone: boolean }

export function taskSettings(app: App): TaskSettings {
  return { stampDone: false, ...app.settings.data<Partial<TaskSettings>>('tasks', {}) };
}

export function doneStamp(app: App): string | undefined {
  return taskSettings(app).stampDone ? dayKey(new Date()) : undefined;
}

export interface ExpectedTask { status: string; text: string }

const SEARCH_RADIUS = 50;

/**
 * Finds the line holding the expected task: the indexed line if it still matches, else the unique
 * matching task within SEARCH_RADIUS lines. Returns -1 when none or several match, since the index can lag the file.
 */
export function locateTaskLine(lines: string[], line: number, expected: ExpectedTask): number {
  // The index drops a trailing block ID from task text, so compare without it.
  const norm = (t: string) => t.replace(/\s\^[\w-]+\s*$/, '').trim();
  const want = norm(expected.text);
  const matches = (i: number) => {
    const t = parseTaskLine(lines[i]);
    return !!t && t.status === expected.status && norm(t.text) === want;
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

/** Rewrites the expected task's line through the vault; refuses with a notice when it cannot be found unambiguously. */
export async function rewriteTaskLine(app: App, path: string, line: number, expected: ExpectedTask, fn: (l: string) => string): Promise<boolean> {
  let ok = false;
  await app.vault.process(path, (text) => {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const at = locateTaskLine(lines, line, expected);
    if (at === -1) return text;
    ok = true;
    lines[at] = fn(lines[at]);
    return lines.join(eol);
  });
  if (!ok) app.ui.notice('The task changed in the file. Try again after the list updates.', { kind: 'error' });
  return ok;
}

function editorLine(app: App) {
  const ed = app.workspace.activeEditor();
  if (!ed) return null;
  const cm = ed.cm;
  const line = cm.state.doc.lineAt(cm.state.selection.main.head);
  if (!parseTaskLine(line.text)) return null;
  return { cm, line };
}

function replaceEditorLine(app: App, fn: (l: string) => string): boolean {
  const at = editorLine(app);
  if (!at) return false;
  const { cm, line } = at;
  cm.dispatch({ changes: { from: line.from, to: line.to, insert: fn(line.text) } });
  return true;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function toKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Writes the due date into the pinned line only if that line still holds the same text in the same editor. */
export function writePickedDue(cm: EditorView, target: { number: number; text: string }, date: string | null): boolean {
  if (!cm.dom.isConnected || target.number > cm.state.doc.lines) return false;
  const line = cm.state.doc.line(target.number);
  if (line.text !== target.text) return false;
  const next = setTaskDue(line.text, date);
  cm.dispatch({ changes: { from: line.from, to: line.to, insert: next } });
  target.text = next;
  return true;
}

/** Opens the app's date picker at `anchor`; `onPick` gets YYYY-MM-DD, or null when cleared. */
export function openDuePicker(app: App, anchor: Anchor, value: string | null, onPick: (date: string | null) => void, onClose?: () => void): void {
  const host = document.createElement('div');
  document.body.append(host);
  let dispose = () => {};
  const close = () => { dispose(); host.remove(); onClose?.(); };
  void import('@/editor/properties/DatePicker').then(({ default: DatePicker }) => {
    dispose = render(() => createComponent(DatePicker, {
      app, anchor, value, withTime: false,
      onChange: (d: Date | null) => onPick(d ? toKey(d) : null),
      onClose: close,
    }), host);
  });
}

/** Opens the date picker at the cursor and writes the chosen due date into the current task line. */
function pickDueDate(app: App): void {
  const at = editorLine(app);
  if (!at) return;
  // Pin the task the picker opened on: the user may switch notes or move the cursor before choosing.
  const target = { number: at.line.number, text: at.line.text };
  const rect = at.cm.coordsAtPos(at.cm.state.selection.main.head);
  openDuePicker(app, rect ? { x: rect.left, y: rect.bottom } : at.cm.dom, null, (date) => {
    if (!writePickedDue(at.cm, target, date)) {
      app.ui.notice('The task line changed while the date picker was open.', { kind: 'error' });
    }
  });
}

export function taskCommands(app: App) {
  return [
    { id: 'tasks:open', name: 'Tasks: open pane', icon: 'list-checks', run: () => app.workspace.revealPane('tasks') },
    { id: 'tasks:set-due', name: 'Tasks: set due date on current line', icon: 'calendar', run: () => pickDueDate(app) },
    { id: 'tasks:toggle-done', name: 'Tasks: toggle done', icon: 'check', run: () => { replaceEditorLine(app, (l) => toggleTaskLine(l, doneStamp(app))); } },
  ];
}
