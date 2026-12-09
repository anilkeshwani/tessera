import { createComponent } from 'solid-js';
import type { App } from '@/core/app';
import { registerEditorExtension } from '@/editor/extensionSlot';
import { registerCodeBlockProcessor } from '@/editor/render/registry';
import { refreshLive } from '@/editor/live/context';
import { ViewPlugin } from '@codemirror/view';
import { tasksEditorExtension } from './editor';
import { renderQueryBlock } from './QueryBlock';
import { ReminderService } from './reminders/service';
import { InboxStatus, openInbox } from './reminders/Inbox';
import type { TaskIndex } from './taskIndex';

/**
 * What needs no stub because nothing triggers it by name: editor chips and suggestions, the `tasks` block and reminders. Reading view and rendered callouts toggle tasks
 * through the editor, so the editor's completion filter covers them too. Runs once the feature has loaded.
 */
export function lateSetup(app: App, index: TaskIndex): { dispose: () => void; showMissed: () => void } {
  const offs: (() => void)[] = [];
  const reminders = new ReminderService(app, index);
  offs.push(() => reminders.dispose());
  offs.push(app.workspace.registerStatusBarItem({ id: 'tasks:missed', order: 30, component: () => createComponent(InboxStatus, { service: reminders }) }));
  offs.push(registerCodeBlockProcessor('tasks', (source, el, ctx) => ctx.addCleanup(renderQueryBlock(ctx.app ?? app, index, source, el, ctx.sourcePath))));
  // Editors opened before this point rendered `tasks` blocks as code; one refresh draws them.
  const refresh = ViewPlugin.define((view) => {
    queueMicrotask(() => { if (view.dom.isConnected) view.dispatch({ effects: refreshLive.of(null) }); });
    return {};
  });
  offs.push(registerEditorExtension(app, () => [tasksEditorExtension(app), refresh]));
  return {
    dispose: () => {
      for (const off of offs.reverse()) off();
    },
    showMissed: () => openInbox(reminders, { x: window.innerWidth - 24, y: window.innerHeight - 40 }),
  };
}
