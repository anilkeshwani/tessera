import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { acquireTaskIndex } from './taskIndex';
import { TasksPane } from './TasksPane';
import { editorTaskCommands } from './editorCommands';
import { lateSetup } from './late';

const DESCRIPTION = 'Task views, natural dates, repeats and reminders.';

export const tasksFeature: Feature = {
  id: 'tasks',
  name: 'Tasks',
  description: DESCRIPTION,
  setup(app) {
    const { index, release } = acquireTaskIndex(app);
    const cmds = editorTaskCommands(app, index);
    const offs = [
      app.workspace.registerPane({ id: 'tasks', title: 'Tasks', icon: 'list-checks', side: 'right', order: 35, component: () => createComponent(TasksPane, { app, index }) }),
      app.commands.register({ id: 'tasks:open', name: 'Tasks: open pane', icon: 'list-checks', run: () => app.workspace.revealPane('tasks') }),
      app.commands.register(cmds.setDue),
      app.commands.register(cmds.toggle),
    ];
    // The rest registers after setup returns: the startup stub lists only the three commands above,
    // so the entry chunk stays within budget. The feature loads in the background shortly after startup.
    let disposed = false;
    let late: (() => void) | null = null;
    queueMicrotask(() => {
      if (!disposed) late = lateSetup(app, index, cmds.extra);
    });
    return () => {
      disposed = true;
      late?.();
      for (const off of offs.reverse()) off();
      release();
    };
  },
};
