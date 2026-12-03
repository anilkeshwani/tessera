import { createEffect, createSignal, onCleanup } from 'solid-js';
import type { SettingsStore } from '@/core/settings';
import type { Platform } from '@/platform/platform';
import { fontStack, loadBundledFont } from './fonts';
import { forcedMode } from './themeCatalog';

/** "#6c5ce7" -> [h, s%, l%]. Null when the string is not a hex color. */
export function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let hue = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue *= 60;
  }
  return [Math.round(hue), Math.round(s * 100), Math.round(l * 100)];
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

/** Theme preference before any vault opens (start screen), from the OS. */
export function applySystemTheme(): () => void {
  const html = document.documentElement;
  const set = () => {
    const dark = darkQuery().matches;
    html.classList.toggle('theme-dark', dark);
    html.classList.toggle('theme-light', !dark);
  };
  set();
  const mq = darkQuery();
  mq.addEventListener('change', set);
  return () => mq.removeEventListener('change', set);
}

/** The accent before themes existed. Saved settings still hold it, so it counts as "no explicit accent". */
const LEGACY_DEFAULT_ACCENT = '#6c5ce7';

/** An explicit accent as clamped HSL, or null when the theme should supply the accent. */
export function explicitAccent(accent: string): [number, number, number] | null {
  if (!accent.trim() || accent.trim().toLowerCase() === LEGACY_DEFAULT_ACCENT) return null;
  const hsl = hexToHsl(accent);
  if (!hsl) return null;
  // Very light or very dark accents lose contrast on both schemes, so clamp lightness.
  return [hsl[0], hsl[1], Math.max(38, Math.min(68, hsl[2]))];
}

/**
 * The theme classes are mirrored onto `<body>`, so a theme's `.theme-dark { --accent: ... }` rule also
 * matches `<body>` and would shadow an inline value on `<html>`. User choices are therefore set on both.
 */
const roots = () => [document.documentElement, document.body].filter(Boolean);
const setVar = (k: string, v: string) => roots().forEach((el) => el.style.setProperty(k, v));
const clearVar = (k: string) => roots().forEach((el) => el.style.removeProperty(k));

const ACCENT_PROPS = ['--accent-h', '--accent-s', '--accent-l', '--accent', '--accent-hover', '--accent-soft', '--accent-link', '--on-accent'];

/**
 * Applies appearance settings to `<html>`: theme class, accent, fonts and sizes. A theme supplies its
 * own accent and fonts through CSS variables; the accent and font settings set inline styles only
 * when the user chose a value, and those win over the theme. Must run inside a reactive root.
 */
export function applyAppearance(settings: SettingsStore): void {
  const html = document.documentElement;
  const [systemDark, setSystemDark] = createSignal(darkQuery().matches);
  const [dark, setDark] = createSignal(false);
  const mq = darkQuery();
  const onMq = () => setSystemDark(mq.matches);
  mq.addEventListener('change', onMq);
  onCleanup(() => mq.removeEventListener('change', onMq));

  createEffect(() => {
    // A single-scheme theme (GitHub Dark Dimmed, Bearded Arc) forces its scheme, also while hovered.
    const forced = forcedMode(settings.themePreview() ?? settings.store.appearance.themeName);
    const t = settings.store.appearance.theme;
    const isDark = forced ? forced === 'dark' : t === 'dark' || (t === 'system' && systemDark());
    setDark(isDark);
    html.classList.toggle('theme-dark', isDark);
    html.classList.toggle('theme-light', !isDark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark ? '#17181b' : '#f4f4f2');
  });

  createEffect(() => {
    const hsl = explicitAccent(settings.store.appearance.accent);
    for (const p of ACCENT_PROPS) clearVar(p);
    if (!hsl) return;
    const [h, s, l] = hsl;
    const set = setVar;
    set('--accent-h', String(h));
    set('--accent-s', `${s}%`);
    set('--accent-l', `${l}%`);
    set('--accent', `hsl(${h} ${s}% ${l}%)`);
    set('--accent-hover', `hsl(${h} ${s}% ${l + 5}%)`);
    set('--accent-soft', `hsl(${h} ${s}% ${l}% / 0.14)`);
    set('--accent-link', dark() ? `hsl(${h} ${Math.max(s, 60)}% 74%)` : `hsl(${h} ${Math.max(s, 55)}% 36%)`);
    set('--on-accent', l >= 58 ? '#14151a' : '#ffffff');
  });

  createEffect(() => {
    const a = settings.store.appearance;
    html.style.setProperty('--font-size-text', `${a.fontSize}px`);
    const font = (v: string, varName: string) => {
      if (!v.trim()) return clearVar(varName);
      void loadBundledFont(v);
      setVar(varName, fontStack(v, `var(${varName}-default)`));
    };
    font(a.interfaceFont, '--font-interface');
    font(a.textFont, '--font-text');
    font(a.monoFont, '--font-mono');
    html.classList.toggle('mono-ligatures-off', !a.monoLigatures);
    html.classList.toggle('readable-line-length', a.readableLineLength);
    html.classList.toggle('hide-inline-title', !a.showInlineTitle);
    html.classList.toggle('hide-ribbon', !a.showRibbon);
    html.classList.toggle('hide-status-bar', !a.showStatusBar);
    html.classList.toggle('hide-view-header', !a.showTabTitleBar);
  });

  createEffect(() => {
    const z = Number(settings.data('zoom', 1));
    (html.style as CSSStyleDeclaration & { zoom: string }).zoom = z && z !== 1 ? String(z) : '';
  });
}

/** Body classes for the platform; set once at startup. */
export function applyPlatformClasses(platform: Platform): void {
  const b = document.body.classList;
  b.toggle('is-electron', platform.shell === 'electron');
  b.toggle('is-electron-mac', platform.shell === 'electron' && platform.isMac);
  b.toggle('is-capacitor', platform.shell === 'capacitor');
  b.toggle('is-ios', platform.isIOS);
  b.toggle('is-android', platform.isAndroid);
  b.toggle('is-apple', platform.isApple);
  b.toggle('is-touch', platform.isMobileDevice || window.matchMedia('(pointer: coarse)').matches);
}
