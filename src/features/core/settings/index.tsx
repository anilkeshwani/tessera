import { lazy, Suspense, type Component } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { UiImpl } from '@/ui/primitives/ui';
import { wsOf } from '@/ui/shell/leafMenu';

/** Settings tabs load on first open, so none of their code is in the startup bundle. */
function lazyTab(app: App, load: () => Promise<{ default: Component<{ app: App }> }>) {
  const C = lazy(load);
  return () => (
    <Suspense fallback={<div class="settings-loading" />}>
      <C app={app} />
    </Suspense>
  );
}

export const settingsFeature: Feature = {
  id: 'settings',
  name: 'Settings',
  description: 'Settings dialog and the built-in settings tabs.',
  core: true,
  setup(app) {
    const ws = wsOf(app);
    const ui = app.ui as UiImpl;
    let open: { close(): void } | null = null;
    ui.settingsOpener = (tabId) => {
      open?.close();
      void import('@/ui/primitives/SettingsModal').then(({ SettingsView }) => {
        open = ui.modal({
          class: 'modal-settings',
          content: (close) => <SettingsView tabs={ws.settingsTabList} initial={tabId} close={close} mobile={ws.isMobile()} />,
        });
      });
    };
    const tabs = [
      { id: 'editor', title: 'Editor', icon: 'pencil-line', order: 10, load: () => import('./editorTab') },
      { id: 'files', title: 'Files and links', icon: 'folder', order: 20, load: () => import('./filesTab') },
      { id: 'appearance', title: 'Appearance', icon: 'palette', order: 30, load: () => import('./appearanceTab') },
      { id: 'hotkeys', title: 'Hotkeys', icon: 'keyboard', order: 40, load: () => import('./hotkeysTab') },
      { id: 'features', title: 'Features', icon: 'puzzle', order: 50, load: () => import('./featuresTab') },
      { id: 'about', title: 'About', icon: 'info', order: 90, load: () => import('./aboutTab') },
    ];
    const offs = tabs.map((t) => app.workspace.registerSettingsTab({ id: t.id, title: t.title, icon: t.icon, order: t.order, section: 'options', component: lazyTab(app, t.load) }));
    return () => {
      offs.forEach((o) => o());
      ui.settingsOpener = null;
    };
  },
};
