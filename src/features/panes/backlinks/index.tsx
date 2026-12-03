import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { BacklinkStatus, BacklinksPane } from './BacklinksPane';

export { BacklinksInDocument } from './BacklinksPane';

export const backlinksFeature: Feature = {
  id: 'backlinks',
  name: 'Backlinks',
  description: 'See which notes link to the current note, and link plain-text mentions.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'backlinks', title: 'Backlinks', icon: 'link', side: 'right', order: 10, component: () => createComponent(BacklinksPane, { app }) }),
      app.workspace.registerStatusBarItem({ id: 'backlinks:count', order: 40, component: () => createComponent(BacklinkStatus, { app }) }),
      app.commands.register({ id: 'backlinks:open', name: 'Backlinks: show backlinks pane', icon: 'link', run: () => app.workspace.revealPane('backlinks') }),
    ];
    return () => offs.forEach((o) => o());
  },
};
