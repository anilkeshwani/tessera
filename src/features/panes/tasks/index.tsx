import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { taskCommands } from './taskActions';
import { TasksPane } from './TasksPane';

export const tasksFeature: Feature = {
  id: 'tasks',
  name: 'Tasks',
  description: 'Lists the tasks in every note by due date, and toggles tasks or sets due dates in place.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'tasks', title: 'Tasks', icon: 'list-checks', side: 'right', order: 35, component: () => createComponent(TasksPane, { app }) }),
      ...taskCommands(app).map((c) => app.commands.register(c)),
    ];
    return () => offs.forEach((o) => o());
  },
};
