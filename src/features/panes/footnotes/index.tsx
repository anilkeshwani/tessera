import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { FootnotesPane } from './FootnotesPane';

export const footnotesFeature: Feature = {
  id: 'footnotes-view',
  name: 'Footnotes view',
  description: 'Lists the footnotes of the current note and jumps to their references.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'footnotes', title: 'Footnotes', icon: 'text-quote', side: 'right', order: 70, component: () => createComponent(FootnotesPane, { app }) }),
      app.commands.register({ id: 'footnotes:open', name: 'Footnotes view: show footnotes', icon: 'text-quote', run: () => app.workspace.revealPane('footnotes') }),
    ];
    return () => offs.forEach((o) => o());
  },
};
