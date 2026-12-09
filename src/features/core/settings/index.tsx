import { lazy, Suspense, type Component } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { loadFeatureText } from '@/features/lazyFeature';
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

const loadWindow = () => Promise.all([import('./SettingsWindow'), loadFeatureText()]).then(([m]) => m);

export const settingsFeature: Feature = {
  id: 'settings',
  name: 'Settings',
  core: true,
  setup(app) {
    const ws = wsOf(app);
    const ui = app.ui as UiImpl;
    let open: { close(): void } | null = null;
    ui.settingsOpener = (tabId) => {
      open?.close();
      void loadWindow().then(({ SettingsWindow }) => {
        open = ui.modal({
          class: 'modal-settings',
          content: (close) => <SettingsWindow tabs={ws.settingsTabList} initial={tabId} close={close} mobile={ws.isMobile()} />,
        });
      });
    };
    // Warm the dialog and the largest tab when the pointer or focus reaches the settings button.
    let warmed = false;
    const warm = (e: Event) => {
      if (warmed || !(e.target as Element | null)?.closest?.('[data-testid="open-settings"]')) return;
      warmed = true;
      void loadWindow();
      void import('./appearanceTab');
    };
    document.addEventListener('pointerover', warm, { passive: true });
    document.addEventListener('focusin', warm, { passive: true });
    const tabs = [
      { id: 'general', title: 'General', icon: 'settings', order: 5, load: () => import('./generalTab') },
      { id: 'editor', title: 'Editor', icon: 'pencil-line', order: 10, load: () => import('./editorTab') },
      { id: 'files', title: 'Files and links', icon: 'folder', order: 20, load: () => import('./filesTab') },
      { id: 'appearance', title: 'Appearance', icon: 'palette', order: 30, load: () => import('./appearanceTab') },
      { id: 'hotkeys', title: 'Keyboard shortcuts', icon: 'keyboard', order: 40, load: () => import('./hotkeysTab') },
      { id: 'features', title: 'Feature toggles', icon: 'sliders-horizontal', order: 50, load: () => import('./featuresTab') },
    ];
    const offs = tabs.map((t) => app.workspace.registerSettingsTab({ id: t.id, title: t.title, icon: t.icon, order: t.order, section: 'options', component: lazyTab(app, t.load) }));
    return () => {
      offs.forEach((o) => o());
      document.removeEventListener('pointerover', warm);
      document.removeEventListener('focusin', warm);
      ui.settingsOpener = null;
    };
  },
};
