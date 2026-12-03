import type { App, Feature } from '@/core/app';
import { canOpenFolder, ensureStyleRoot, openFolder, removeFromStyleRoot, THEMES_DIR } from '../shared';
import { lazyTab } from '../lazyTab';
import { createThemeController } from './controller';

/** Mirrors the theme class from `<html>` onto `<body>`, so `body.theme-dark` selectors in themes match. */
function mirrorThemeClasses(): () => void {
  const html = document.documentElement;
  const sync = () => {
    for (const c of ['theme-light', 'theme-dark']) document.body.classList.toggle(c, html.classList.contains(c));
  };
  sync();
  const mo = new MutationObserver(sync);
  mo.observe(html, { attributes: true, attributeFilter: ['class'] });
  return () => {
    mo.disconnect();
    document.body.classList.remove('theme-light', 'theme-dark');
  };
}

export const themesFeature: Feature = {
  id: 'themes',
  name: 'Themes',
  description: 'Built-in and vault themes, with live preview.',
  core: true,
  setup(app: App) {
    const root = ensureStyleRoot();
    const controller = createThemeController(app, {
      theme: root.querySelector<HTMLStyleElement>('#tessera-theme')!,
      compat: root.querySelector<HTMLStyleElement>('#tessera-compat')!,
    });
    const stopMirror = mirrorThemeClasses();
    const offs = [
      app.workspace.registerSettingsTab({ id: 'themes', title: 'Themes', icon: 'sparkles', order: 31, section: 'options', component: lazyTab(app, () => import('./ThemesTab')) }),
      app.commands.register({ id: 'themes:reload', name: 'Themes: reload themes', icon: 'refresh-cw', run: () => controller.reload().then(() => app.ui.notice('Themes reloaded')) }),
    ];
    if (canOpenFolder(app)) offs.push(app.commands.register({ id: 'themes:open-folder', name: 'Themes: open themes folder', icon: 'folder-open', run: () => void openFolder(app, THEMES_DIR) }));
    return () => {
      offs.forEach((o) => o());
      stopMirror();
      controller.dispose();
      removeFromStyleRoot(['tessera-compat', 'tessera-theme'], false);
    };
  },
};
