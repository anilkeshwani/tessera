import type { App, Feature } from '@/core/app';
import { lazyTab } from '../lazyTab';
import { PLUGINS_DIR, canOpenFolder, openFolder } from '../shared';
import { createPluginManager, type PluginManager } from './loader';
import { pluginSettingsComponent } from './PluginSettingsTab';

const managers = new WeakMap<App, PluginManager>();
export function pluginManager(app: App): PluginManager | undefined {
  return managers.get(app);
}

export const pluginsFeature: Feature = {
  id: 'plugins',
  name: 'Plugins',
  description: 'Loads plugins from the vault. Off until the user enables plugins.',
  core: true,
  setup(app) {
    const manager = createPluginManager(app, {
      registry: async () => {
        try {
          return await import('@/editor/render/registry');
        } catch (err) {
          console.warn('plugins: the Markdown renderer is unavailable', err);
          return null;
        }
      },
      settingsComponent: pluginSettingsComponent,
    });
    managers.set(app, manager);
    const offs = [
      app.workspace.registerSettingsTab({ id: 'plugins', title: 'Plugins', icon: 'puzzle', order: 33, section: 'options', count: () => manager.records().length ? { n: manager.records().length, unit: 'installed' } : undefined, component: lazyTab(app, () => import('./PluginsTab')) }),
      app.commands.register({ id: 'plugins:reload', name: 'Plugins: reload all plugins', icon: 'refresh-cw', run: async () => {
        await manager.scan();
        if (manager.pluginsEnabled()) {
          for (const r of manager.records()) if (r.status === 'enabled') await manager.reload(r.id);
        }
        app.ui.notice('Plugins reloaded');
      } }),
    ];
    if (canOpenFolder(app)) offs.push(app.commands.register({ id: 'plugins:open-folder', name: 'Plugins: open plugins folder', icon: 'folder-open', run: () => void openFolder(app, PLUGINS_DIR) }));
    void manager.init().catch((err) => console.error('plugins failed to start', err));
    return () => {
      offs.forEach((o) => o());
      void manager.dispose();
      managers.delete(app);
    };
  },
};
