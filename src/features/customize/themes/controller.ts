import { createEffect, createMemo, createSignal, on, untrack, type Accessor } from 'solid-js';
import { reconcile } from 'solid-js/store';
import type { App } from '@/core/app';
import { cacheLastTheme, cacheLayout, START_THEME_ID, vaultCacheId } from '@/core/skin/bootCache';
import { applyLayout, LAYOUT_KEYS, LAYOUT_OPTIONS, mergeLayout, parseLayout, type LayoutKey, type SkinLayout } from '@/core/skin/layout';
import { MOSAIC_THEME, setMosaicPalette } from '@/core/skin/mosaic';
import { disposeSkinModules, ensureSkinModules } from '@/features/skin';
import { loadBundledFont } from '@/ui/fonts';
import { prepareCss } from './css';
import { BUILTIN_THEMES } from './builtin';
import { COMPAT_CSS } from './compat';
import { LAYOUT_LABELS } from './layoutLabels';
import { discoverThemes, forcedModeOf, type ThemeInfo } from './themes';

export interface ThemeController {
  readonly ready: Promise<void>;
  themes: Accessor<ThemeInfo[]>;
  /** Stored key of the applied theme. */
  active: Accessor<string>;
  /** Re-reads the theme folders and the active stylesheet. */
  reload(): Promise<void>;
  apply(key: string): void;
  /** Shows a theme without saving it. `null` restores the applied one. */
  preview(key: string | null): void;
  /** The layout a theme asks for. Empty for Vanilla and for themes from the Obsidian config. */
  themeLayout(key: string): Partial<SkinLayout>;
  /** The user's overrides, validated. */
  overrides: Accessor<Partial<SkinLayout>>;
  /** The layout in effect for the applied theme. */
  effectiveLayout: Accessor<SkinLayout>;
  /** Sets one override; `undefined` returns the option to the theme's value. */
  setOverride<K extends LayoutKey>(key: K, value: SkinLayout[K] | undefined): void;
  /** Flips a two-value option, storing an override only where it differs from the theme. */
  toggle(key: LayoutKey): void;
  resetLayout(): void;
  dispose(): void;
}

const controllers = new WeakMap<App, ThemeController>();

function builtinInfo(key: string): ThemeInfo | undefined {
  const theme = BUILTIN_THEMES.find((theme) => `builtin:${theme.id}` === key);
  return theme ? { ...theme, key, source: 'builtin' } : undefined;
}

const loadFonts = (families: string[]) => Promise.allSettled(families.map(async (family) => {
  await loadBundledFont(family);
  await document.fonts?.load(`16px "${family}"`);
}));

export async function preloadTheme(key: string): Promise<void> {
  const theme = builtinInfo(key);
  if (theme) await Promise.allSettled([theme.load(), loadFonts(theme.fonts ?? [])]);
}

export function themeController(app: App): ThemeController | undefined {
  return controllers.get(app);
}

/** Must run inside the feature's reactive root: it creates effects on the settings. */
export function createThemeController(app: App, el: { theme: HTMLStyleElement; compat?: HTMLStyleElement }): ThemeController {
  if (el.compat) el.compat.textContent = COMPAT_CSS;
  const [themes, setThemes] = createSignal<ThemeInfo[]>([]);
  const cache = new Map<string, string>();
  const warned = new Set<string>();
  let token = 0;
  let previewing: string | null = null;
  let ready: Promise<void>;
  let disposed = false;
  const offs: (() => void)[] = [];

  const active = () => app.settings.store.appearance.themeName;
  const info = (key: string) => themes().find((t) => t.key === key) ?? builtinInfo(key);
  const themeLayout = (key: string): Partial<SkinLayout> => {
    const t = info(key);
    return t && t.source !== 'obsidian' ? parseLayout(t.layout) : {};
  };
  // The spread reads every key, so the memo follows additions and removals in the store.
  const overrides = createMemo(() => parseLayout({ ...(app.settings.store.appearance.layout ?? {}) }), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const effectiveLayout = createMemo(() => mergeLayout(themeLayout(active()), overrides()));

  async function cssFor(key: string): Promise<string> {
    if (!key || key === MOSAIC_THEME) return '';
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const t = info(key);
    if (!t) return '';
    let css = '';
    try {
      const prepared = prepareCss(await t.load());
      css = prepared.css;
      if ((prepared.refused || prepared.removed.length) && !warned.has(key)) {
        warned.add(key);
        console.warn(`theme "${t.name}": ${prepared.refused ? 'refused' : `removed ${prepared.removed.length} external reference(s)`}`, prepared.removed);
        app.ui.notice(
          prepared.refused
            ? `Theme "${t.name}" was not applied: this browser cannot check stylesheets for remote resources.`
            : `Theme "${t.name}" asked to load remote or external resources. Tessera removed ${prepared.removed.length}.`,
          { kind: 'error' },
        );
      }
    } catch (err) {
      console.warn(`theme "${t.name}" could not be read`, err);
    }
    cache.set(key, css);
    return css;
  }

  /** Writes the layout for a shown theme to `<html>`, and remembers it for the next launch unless it is a preview. */
  function showLayout(key: string): void {
    const layout = mergeLayout(themeLayout(key), untrack(overrides));
    applyLayout(layout);
    ensureSkinModules(app);
    if (previewing !== null) return;
    const on: Record<string, string> = {};
    for (const k of LAYOUT_KEYS) if (layout[k] !== LAYOUT_OPTIONS[k][0]) on[k] = layout[k];
    cacheLayout(vaultCacheId(app.fs), on);
    cacheLastTheme(key);
  }

  async function show(key: string): Promise<void> {
    const t = ++token;
    if (key && !builtinInfo(key)) await ready;
    const css = await cssFor(key);
    if (disposed || t !== token) return;
    await loadFonts(info(key)?.fonts ?? []);
    if (disposed || t !== token) return;
    if (el.theme.textContent !== css) el.theme.textContent = css;
    setMosaicPalette(key === MOSAIC_THEME);
    // The start screen's borrowed theme has done its job once the open vault's own is in place.
    document.getElementById(START_THEME_ID)?.remove();
    // CSS and layout change together, and a stale preview cannot win: both sit behind the token check.
    showLayout(key);
  }

  async function refresh(): Promise<void> {
    try {
      setThemes(await discoverThemes(app.fs));
    } catch (err) {
      console.warn('could not list themes', err);
    }
  }

  ready = refresh();
  const initialTheme = show(untrack(active));
  createEffect(on(active, (key) => void show(previewing ?? key), { defer: true }));
  // Overrides change the layout only; the stylesheet stays.
  createEffect(on(overrides, () => void ready.then(() => !disposed && showLayout(previewing ?? untrack(active))), { defer: true }));

  // Keeps the stored forced scheme in step with the active theme, so startup needs no theme catalog.
  createEffect(() => {
    const key = active();
    const list = themes();
    if (!list.length) return;
    const t = list.find((x) => x.key === key);
    if (key && !t) return;
    const forced = forcedModeOf(t) ?? undefined;
    if (untrack(() => app.settings.store.appearance.forcedMode) !== forced) app.settings.set('appearance', 'forcedMode', forced);
  });

  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < 1500) return;
    lastFocus = Date.now();
    void controller.reload();
  };
  window.addEventListener('focus', onFocus);

  const writeOverrides = (next: Partial<SkinLayout>) => app.settings.set('appearance', 'layout', reconcile(next) as never);

  const controller: ThemeController = {
    ready: initialTheme,
    themes,
    active,
    themeLayout,
    overrides,
    effectiveLayout,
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
      app.settings.setThemePreview(key, key === null ? null : forcedModeOf(info(key)));
      void show(key ?? untrack(active));
    },
    setOverride(key, value) {
      const next = { ...untrack(overrides) } as Record<LayoutKey, string>;
      if (value === undefined) delete next[key];
      else next[key] = value;
      writeOverrides(parseLayout(next));
    },
    toggle(key) {
      const values = LAYOUT_OPTIONS[key] as readonly string[];
      const now = untrack(effectiveLayout)[key];
      const target = now === values[0] ? values[1] : values[0];
      const fromTheme = mergeLayout(themeLayout(untrack(active)))[key];
      controller.setOverride(key, (target === fromTheme ? undefined : target) as never);
    },
    resetLayout() {
      writeOverrides({});
    },
    dispose() {
      disposed = true;
      app.settings.setThemePreview(null);
      window.removeEventListener('focus', onFocus);
      offs.forEach((o) => o());
      void disposeSkinModules(app);
      el.theme.textContent = '';
    },
  };

  // Palette commands for the two-value options with a command name. Registered here, so they cost nothing at startup.
  for (const key of LAYOUT_KEYS) {
    const command = LAYOUT_LABELS[key].command;
    if (!command || LAYOUT_OPTIONS[key].length !== 2) continue;
    offs.push(app.commands.register({ id: `appearance:layout-${key}`, name: `Appearance: ${command}`, icon: 'layout', run: () => controller.toggle(key) }));
  }
  offs.push(app.commands.register({ id: 'appearance:layout-reset', name: 'Appearance: reset layout to theme default', icon: 'rotate-ccw', run: () => controller.resetLayout() }));

  controllers.set(app, controller);
  return controller;
}
