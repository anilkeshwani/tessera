import { createEffect, getOwner, runWithOwner } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { applyCachedLayout, START_THEME_ID, vaultCacheId } from '@/core/skin/bootCache';
import { applyLayout, mergeLayout } from '@/core/skin/layout';
import { MOSAIC_LAYOUT, MOSAIC_THEME, setMosaicPalette } from '@/core/skin/mosaic';
import { canOpenFolder, ensureStyleRoot, openFolder, removeFromStyleRoot, THEMES_DIR } from '../shared';
import { lazyTab } from '../lazyTab';
import { COMPAT_CSS } from './compat';
import type { ThemeController } from './controller';

const pending = new WeakMap<App, Promise<ThemeController | undefined>>();

/** The theme controller once its chunk has loaded. Undefined when the feature is not set up or failed. */
export function themeControllerReady(app: App): Promise<ThemeController | undefined> {
  return pending.get(app) ?? Promise.resolve(undefined);
}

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

const LINE_HEIGHT_VAR = '--line-height-text';

/**
 * Applies the line-height setting (stored under `data.lineHeight`) to the note text token. It sets the
 * value on `<html>` and `<body>` because themes can override the token on either through mirrored classes.
 */
function applyLineHeight(app: App): () => void {
  const targets = () => [document.documentElement, document.body];
  createEffect(() => {
    const v = Number(app.settings.data('lineHeight', 1.6));
    const custom = Number.isFinite(v) && v >= 1 && v <= 3 && v !== 1.6;
    for (const el of targets()) {
      if (custom) el.style.setProperty(LINE_HEIGHT_VAR, String(v));
      else el.style.removeProperty(LINE_HEIGHT_VAR);
    }
  });
  return () => targets().forEach((el) => el.style.removeProperty(LINE_HEIGHT_VAR));
}

export const themesFeature: Feature = {
  id: 'themes',
  name: 'Themes',
  description: 'Built-in and vault themes, with live preview.',
  core: true,
  setup(app: App) {
    const root = ensureStyleRoot();
    const theme = root.querySelector<HTMLStyleElement>('#tessera-theme')!;
    root.querySelector<HTMLStyleElement>('#tessera-compat')!.textContent = COMPAT_CSS;
    const { themeName, layout } = app.settings.store.appearance;
    const mosaic = themeName === MOSAIC_THEME;
    const wasMosaic = document.documentElement.hasAttribute('data-theme-mosaic');
    setMosaicPalette(mosaic);
    if (mosaic || !themeName || wasMosaic) applyLayout(mergeLayout(mosaic ? MOSAIC_LAYOUT : null, layout));
    if (themeName && !mosaic) applyCachedLayout(vaultCacheId(app.fs));
    if (mosaic || !themeName) document.getElementById(START_THEME_ID)?.remove();
    let disposed = false;
    const owner = getOwner();
    const ready = import('./controller').then(
      (m) => (disposed ? undefined : runWithOwner(owner, () => m.createThemeController(app, { theme }))),
      (err) => {
        console.error('theme controller failed to load', err);
        return undefined;
      },
    );
    pending.set(app, ready);
    const stopMirror = mirrorThemeClasses();
    const stopLineHeight = applyLineHeight(app);
    const offs = [
      app.workspace.registerSettingsTab({ id: 'themes', title: 'Themes', icon: 'sparkles', order: 31, section: 'options', component: lazyTab(app, () => import('./ThemesTab')) }),
      app.commands.register({ id: 'themes:reload', name: 'Themes: reload themes', icon: 'refresh-cw', run: () => ready.then((c) => c?.reload()).then(() => app.ui.notice('Themes reloaded')) }),
    ];
    if (canOpenFolder(app)) offs.push(app.commands.register({ id: 'themes:open-folder', name: 'Themes: open themes folder', icon: 'folder-open', run: () => void openFolder(app, THEMES_DIR) }));
    return () => {
      offs.forEach((o) => o());
      stopMirror();
      stopLineHeight();
      disposed = true;
      void ready.then((c) => c?.dispose());
      removeFromStyleRoot(['tessera-compat', 'tessera-theme'], false);
    };
  },
};
