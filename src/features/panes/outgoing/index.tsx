import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { OutgoingPane } from './OutgoingPane';

export const outgoingLinksFeature: Feature = {
  id: 'outgoing-links',
  name: 'Outgoing links',
  description: 'Lists the links in the current note, unresolved links and mentions of other notes.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'outgoing-links', title: 'Outgoing links', icon: 'link-2', side: 'right', order: 20, component: () => createComponent(OutgoingPane, { app }) }),
      app.commands.register({ id: 'outgoing-links:open', name: 'Outgoing links: show outgoing links pane', icon: 'link-2', run: () => app.workspace.revealPane('outgoing-links') }),
    ];
    return () => offs.forEach((o) => o());
  },
};
