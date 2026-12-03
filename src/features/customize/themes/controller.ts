import { createEffect, createSignal, untrack, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { loadBundledFont } from '@/ui/fonts';
import { builtinThemeMeta } from '@/ui/themeCatalog';
import { COMPAT_CSS } from './compat';
import { discoverThemes, prepareCss, type ThemeInfo } from './themes';

export interface ThemeController {
  themes: Accessor<ThemeInfo[]>;
  /** Stored key of the applied theme. */
  active: Accessor<string>;
  /** Re-reads the theme folders and the active stylesheet. */
  reload(): Promise<void>;
  apply(key: string): void;
  /** Shows a theme without saving it. `null` restores the applied one. */
  preview(key: string | null): void;
  dispose(): void;
}

const controllers = new WeakMap<App, ThemeController>();

export function themeController(app: App): ThemeController | undefined {
  return controllers.get(app);
}

/** Must run inside the feature's reactive root: it creates an effect on the settings. */
export function createThemeController(app: App, el: { theme: HTMLStyleElement; compat: HTMLStyleElement }): ThemeController {
  const [themes, setThemes] = createSignal<ThemeInfo[]>([]);
  const cache = new Map<string, string>();
  const warned = new Set<string>();
  let token = 0;
  let previewing: string | null = null;
  let ready: Promise<void>;
  let disposed = false;

  el.compat.textContent = COMPAT_CSS;
  const active = () => app.settings.store.appearance.themeName;

  async function cssFor(key: string): Promise<string> {
    if (!key) return '';
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const info = themes().find((t) => t.key === key);
    if (!info) return '';
    let css = '';
    try {
      const prepared = prepareCss(await info.load());
      css = prepared.css;
      if ((prepared.refused || prepared.removed.length) && !warned.has(key)) {
        warned.add(key);
        console.warn(`theme "${info.name}": ${prepared.refused ? 'refused' : `removed ${prepared.removed.length} external reference(s)`}`, prepared.removed);
        app.ui.notice(
          prepared.refused
            ? `Theme "${info.name}" was not applied: this browser cannot check stylesheets for remote resources.`
            : `Theme "${info.name}" asked to load remote or external resources. Tessera removed ${prepared.removed.length}.`,
          { kind: 'error' },
        );
      }
    } catch (err) {
      console.warn(`theme "${info.name}" could not be read`, err);
    }
    cache.set(key, css);
    return css;
  }

  async function show(key: string): Promise<void> {
    const t = ++token;
    await ready;
    const css = await cssFor(key);
    if (disposed || t !== token) return;
    for (const family of builtinThemeMeta(key.replace(/^builtin:/, ''))?.fonts ?? []) if (key.startsWith('builtin:')) void loadBundledFont(family);
    if (el.theme.textContent !== css) el.theme.textContent = css;
  }

  async function refresh(): Promise<void> {
    try {
      setThemes(await discoverThemes(app.fs));
    } catch (err) {
      console.warn('could not list themes', err);
    }
  }

  ready = refresh();
  createEffect(() => {
    const key = active();
    untrack(() => void show(previewing ?? key));
  });

  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < 1500) return;
    lastFocus = Date.now();
    void controller.reload();
  };
  window.addEventListener('focus', onFocus);

  const controller: ThemeController = {
    themes,
    active,
    async reload() {
      cache.clear();
      ready = refresh();
      await ready;
      await show(previewing ?? untrack(active));
    },
    apply(key) {
      previewing = null;
      app.settings.setThemePreview(null);
      app.settings.set('appearance', 'themeName', key);
    },
    preview(key) {
      previewing = key;
      app.settings.setThemePreview(key);
      void show(key ?? untrack(active));
    },
    dispose() {
      disposed = true;
      app.settings.setThemePreview(null);
      window.removeEventListener('focus', onFocus);
      el.theme.textContent = '';
      el.compat.textContent = '';
    },
  };
  controllers.set(app, controller);
  return controller;
}
