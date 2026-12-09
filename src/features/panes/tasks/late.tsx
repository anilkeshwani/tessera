import { createComponent } from 'solid-js';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import { registerEditorExtension } from '@/editor/extensionSlot';
import { registerCodeBlockProcessor } from '@/editor/render/registry';
import { refreshLive } from '@/editor/live/context';
import { ViewPlugin } from '@codemirror/view';
import { tasksEditorExtension } from './editor';
import { renderQueryBlock } from './QueryBlock';
import { ReminderService } from './reminders/service';
import { InboxStatus, openInbox } from './reminders/Inbox';
import { TaskSettingsTab } from './SettingsTab';
import type { TaskIndex } from './taskIndex';

/**
 * Everything the startup stub does not list: extra commands, the settings tab, editor chips and
 * suggestions, the `tasks` block and reminders. Reading view and rendered callouts toggle tasks
 * through the editor, so the editor's completion filter covers them too. Runs once the feature has loaded.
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
  return () => {
    for (const off of offs.reverse()) off();
  };
}
