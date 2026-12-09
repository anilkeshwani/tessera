import { createComponent } from 'solid-js';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import { registerEditorExtension, registerReadingExtension } from '@/editor/extensionSlot';
import { registerCodeBlockProcessor } from '@/editor/render/registry';
import { refreshLive } from '@/editor/live/context';
import { ViewPlugin } from '@codemirror/view';
import { tasksEditorExtension } from './editor';
import { renderQueryBlock } from './QueryBlock';
import { ReminderService } from './reminders/service';
import { InboxStatus, openInbox } from './reminders/Inbox';
import { TaskSettingsTab } from './SettingsTab';
import { setTaskStatus } from './model/task';
import { parseLine } from './model/fields';
import { isClosed } from './model/status';
import { completeOptions } from './actions';
import type { TaskIndex } from './taskIndex';

/**
 * Everything the startup stub does not list: extra commands, the settings tab, editor chips and
 * suggestions, the `tasks` block, reading view toggles and reminders. Runs once the feature has loaded.
 */
export function lateSetup(app: App, index: TaskIndex, extra: Command[]): () => void {
  const offs: (() => void)[] = [];
  const reminders = new ReminderService(app, index);
  offs.push(() => reminders.dispose());
  for (const c of extra) offs.push(app.commands.register(c));
  offs.push(app.commands.register({
    id: 'tasks:show-missed', name: 'Tasks: show missed reminders', icon: 'clock',
    run: () => openInbox(reminders, { x: window.innerWidth - 24, y: window.innerHeight - 40 }),
  }));
  offs.push(app.workspace.registerSettingsTab({ id: 'tasks', title: 'Tasks', icon: 'list-checks', section: 'features', order: 25, component: () => createComponent(TaskSettingsTab, { app }) }));
  offs.push(app.workspace.registerStatusBarItem({ id: 'tasks:missed', order: 30, component: () => createComponent(InboxStatus, { service: reminders }) }));
  offs.push(registerCodeBlockProcessor('tasks', (source, el, ctx) => ctx.addCleanup(renderQueryBlock(ctx.app ?? app, index, source, el, ctx.sourcePath))));
  // Editors opened before this point rendered `tasks` blocks as code; one refresh draws them.
  const refresh = ViewPlugin.define((view) => {
    queueMicrotask(() => { if (view.dom.isConnected) view.dispatch({ effects: refreshLive.of(null) }); });
    return {};
  });
  offs.push(registerEditorExtension(app, () => [tasksEditorExtension(app), refresh]));
  offs.push(registerReadingExtension(app, (surface) => {
    // Reading view toggles go through the task model too, so done dates and repeats match the editor.
    const onClick = (e: MouseEvent) => {
      const box = (e.target as HTMLElement).closest?.<HTMLInputElement>('input.task-list-item-checkbox');
      const li = box?.closest<HTMLElement>('.task-list-item');
      if (!box || !li || box.closest('.tk-block') || li.closest('.md-rendered') !== surface.host) return;
      const line = Number(li.dataset.line);
      if (Number.isNaN(line)) return;
      e.preventDefault();
      e.stopPropagation();
      void app.vault.process(surface.path(), (text) => {
        const eol = text.includes('\r\n') ? '\r\n' : '\n';
        const lines = text.split(/\r?\n/);
        const p = line < lines.length ? parseLine(lines[line]) : null;
        if (!p) return text;
        const r = setTaskStatus(lines[line], isClosed(p.status) ? ' ' : 'x', completeOptions(app));
        lines.splice(line, 1, ...r.lines);
        if (r.badRule) app.ui.notice(`Could not read the repeat rule "${r.badRule}", so no next task was added.`, { kind: 'error' });
        return lines.join(eol);
      }).catch((err) => {
        console.error(err);
        app.ui.notice('Could not update the task', { kind: 'error' });
      });
    };
    surface.host.addEventListener('click', onClick, true);
    return { dispose: () => surface.host.removeEventListener('click', onClick, true) };
  }));
  return () => {
    for (const off of offs.reverse()) off();
  };
}
