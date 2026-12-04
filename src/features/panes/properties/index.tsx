import { createComponent } from 'solid-js';
import type { Feature } from '@/core/app';
import { AllPropertiesPane } from './AllPropertiesPane';
import { FilePropertiesPane } from './FilePropertiesPane';
import { typesStore } from './typesStore';

export const propertiesFeature: Feature = {
  id: 'properties-view',
  name: 'Properties view',
  description: 'Edit the properties of the current note and manage property names and types across the vault.',
  setup(app) {
    const types = typesStore(app);
    const offs = [
      app.workspace.registerPane({ id: 'file-properties', title: 'File properties', icon: 'file-properties', side: 'right', order: 50, component: () => createComponent(FilePropertiesPane, { app }) }),
      app.workspace.registerPane({ id: 'all-properties', title: 'All properties', icon: 'properties', side: 'right', order: 60, component: () => createComponent(AllPropertiesPane, { app }) }),
      app.commands.register({ id: 'properties:open', name: 'Properties view: show file properties', icon: 'file-properties', run: () => app.workspace.revealPane('file-properties') }),
      app.commands.register({ id: 'properties:open-vault', name: 'Properties view: show all properties', icon: 'properties', run: () => app.workspace.revealPane('all-properties') }),
      () => types.dispose(),
    ];
    return () => offs.forEach((o) => o());
  },
};
