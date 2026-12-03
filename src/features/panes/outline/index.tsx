import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { OutlinePane } from './OutlinePane';

export const outlineFeature: Feature = {
  id: 'outline',
  name: 'Outline',
  description: 'Shows the headings of the current note and lets you jump to or reorder sections.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'outline', title: 'Outline', icon: 'list-tree', side: 'right', order: 40, component: () => createComponent(OutlinePane, { app }) }),
      app.commands.register({ id: 'outline:open', name: 'Outline: show outline', icon: 'list-tree', run: () => app.workspace.revealPane('outline') }),
    ];
    return () => offs.forEach((o) => o());
  },
};
