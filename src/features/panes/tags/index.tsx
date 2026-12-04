import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { tagCommands } from './tagActions';
import { TagsPane } from './TagsPane';

export const tagsFeature: Feature = {
  id: 'tags-view',
  name: 'Tags view',
  description: 'Browse every tag in the vault, search by tag, and rename, merge, nest or delete tags across notes.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'tags', title: 'Tags', icon: 'tags', side: 'right', order: 30, component: () => createComponent(TagsPane, { app }) }),
      app.commands.register({ id: 'tags-view:open', name: 'Tags view: show tags', icon: 'tags', run: () => app.workspace.revealPane('tags') }),
      ...tagCommands(app).map((c) => app.commands.register(c)),
    ];
    return () => offs.forEach((o) => o());
  },
};
