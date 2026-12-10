import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { acquireTaskIndex } from './taskIndex';
import { TasksPane } from './TasksPane';
import { editorTaskCommands } from './editorCommands';
import { lateSetup } from './late';
import { TaskSettingsTab } from './SettingsTab';

const DESCRIPTION = 'Task views, natural dates, repeats and reminders.';

export const tasksFeature: Feature = {
  id: 'tasks',
  name: 'Tasks',
  description: DESCRIPTION,
  setup(app) {
    const { index, release } = acquireTaskIndex(app);
    const cmds = editorTaskCommands(app, index);
    let late: ReturnType<typeof lateSetup> | null = null;
    const offs = [
      app.workspace.registerPane({ id: 'tasks', title: 'Tasks', icon: 'list-checks', side: 'right', order: 35, component: () => createComponent(TasksPane, { app, index }) }),
      app.commands.register({ id: 'tasks:open', name: 'Tasks: open pane', icon: 'list-checks', run: () => app.workspace.revealPane('tasks') }),
      app.commands.register(cmds.setDue),
      app.commands.register(cmds.toggle),
      ...cmds.extra.map((c) => app.commands.register(c)),
      app.commands.register({ id: 'tasks:show-missed', name: 'Tasks: show missed reminders', icon: 'clock', run: () => late?.showMissed() }),
      app.workspace.registerSettingsTab({ id: 'tasks', title: 'Tasks', icon: 'list-checks', section: 'features', order: 25, component: () => createComponent(TaskSettingsTab, { app }) }),
    ];
    // Reminders, the status bar entry, editor chips and the `tasks` block start after setup returns,
    // so the manifest test and the first frame see only the registrations above.
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) late = lateSetup(app, index);
    });
    return () => {
      disposed = true;
      late?.dispose();
      for (const off of offs.reverse()) off();
      release();
    };
  },
};
