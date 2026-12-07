import type { App, Feature } from '@/core/app';
import { canOpenFolder, ensureStyleRoot, openFolder, removeFromStyleRoot, SNIPPETS_DIR } from '../shared';
import { lazyTab } from '../lazyTab';
import { createSnippetController } from './controller';

export const snippetsFeature: Feature = {
  id: 'snippets',
  name: 'CSS snippets',
  description: 'Toggleable CSS files from the vault that load after the theme.',
  core: true,
  setup(app: App) {
    const controller = createSnippetController(app, ensureStyleRoot());
    const offs = [
      app.workspace.registerSettingsTab({ id: 'snippets', title: 'CSS snippets', icon: 'code', order: 32, section: 'options', count: () => controller.snippets().length ? { n: controller.snippets().length, unit: 'installed' } : undefined, component: lazyTab(app, () => import('./SnippetsTab')) }),
      app.commands.register({ id: 'snippets:reload', name: 'CSS snippets: reload snippets', icon: 'refresh-cw', run: () => controller.reload().then(() => app.ui.notice('Snippets reloaded')) }),
      app.commands.register({
        id: 'snippets:new', name: 'CSS snippets: new snippet', icon: 'plus',
        run: async () => {
          const name = await app.ui.prompt({ title: 'New CSS snippet', placeholder: 'my-snippet', confirmLabel: 'Create' });
          if (!name?.trim()) return;
          try {
            await controller.create(name);
            app.ui.notice('Snippet created and enabled');
          } catch (err) {
            app.ui.notice((err as Error).message, { kind: 'error' });
          }
        },
      }),
    ];
    if (canOpenFolder(app)) offs.push(app.commands.register({ id: 'snippets:open-folder', name: 'CSS snippets: open snippets folder', icon: 'folder-open', run: () => void openFolder(app, SNIPPETS_DIR) }));
    return () => {
      offs.forEach((o) => o());
      controller.dispose();
      removeFromStyleRoot([], true);
    };
  },
};
