import { render } from 'solid-js/web';
import { createComponent } from 'solid-js';
import type { App } from '@/core/app';
import { dayKey, parseTaskLine, setTaskDue, toggleTaskLine } from './taskParser';

export interface TaskSettings { stampDone: boolean }

export function taskSettings(app: App): TaskSettings {
  return { stampDone: false, ...app.settings.data<Partial<TaskSettings>>('tasks', {}) };
}

export function doneStamp(app: App): string | undefined {
  return taskSettings(app).stampDone ? dayKey(new Date()) : undefined;
}

/** Rewrites one line of a file through the vault, leaving it alone if it is no longer a task. */
export async function rewriteTaskLine(app: App, path: string, line: number, fn: (l: string) => string): Promise<void> {
  await app.vault.process(path, (text) => {
    const lines = text.split('\n');
    if (line >= lines.length || !parseTaskLine(lines[line])) return text;
    lines[line] = fn(lines[line]);
    return lines.join('\n');
  });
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

/** Opens the app's date picker at the cursor and writes the chosen due date into the current task line. */
function pickDueDate(app: App): void {
  const at = editorLine(app);
  if (!at) return;
  const rect = at.cm.coordsAtPos(at.cm.state.selection.main.head);
  const host = document.createElement('div');
  document.body.append(host);
  let dispose = () => {};
  const close = () => { dispose(); host.remove(); };
  void import('@/editor/properties/DatePicker').then(({ default: DatePicker }) => {
    dispose = render(() => createComponent(DatePicker, {
      app,
      anchor: rect ? { x: rect.left, y: rect.bottom } : at.cm.dom,
      value: null,
      withTime: false,
      onChange: (d: Date | null) => { replaceEditorLine(app, (l) => setTaskDue(l, d ? toKey(d) : null)); },
      onClose: close,
    }), host);
  });
}

export function taskCommands(app: App) {
  return [
    { id: 'tasks:open', name: 'Tasks: open pane', icon: 'list-checks', run: () => app.workspace.revealPane('tasks') },
    { id: 'tasks:set-due', name: 'Tasks: set due date on current line', icon: 'calendar', run: () => pickDueDate(app) },
    { id: 'tasks:toggle-done', name: 'Tasks: toggle done', icon: 'check', run: () => { replaceEditorLine(app, (l) => toggleTaskLine(l, doneStamp(app))); } },
  ];
}
