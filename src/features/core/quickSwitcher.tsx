import type { App, Feature } from '@/core/app';
import { openPaletteScope } from './commandPalette';

export const openQuickSwitcher = (app: App): void => openPaletteScope(app, 'notes');

export const quickSwitcherFeature: Feature = {
  id: 'switcher',
  name: 'Quick switcher',
  description: 'Jump to any note by name or alias, or create one.',
  core: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'switcher:open', name: 'Open quick switcher', icon: 'file-search', run: () => openQuickSwitcher(app) }),
      app.workspace.registerRibbonAction({ id: 'switcher', title: 'Open quick switcher', icon: 'file-search', order: 10, onClick: () => openQuickSwitcher(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
