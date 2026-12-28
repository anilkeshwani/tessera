import { createEffect, createSignal, onCleanup } from 'solid-js';
import { DEFAULT_SETTINGS, type SettingsStore } from '@/core/settings';
import { syncThemeColor } from '@/core/skin/mosaic';
import type { Platform } from '@/platform/platform';
import { fontStack, loadBundledFont } from './fonts';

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
    syncThemeColor();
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

/** Relative luminance of an `hsl()` color (WCAG 2.x). */
function hslLuminance(h: number, s: number, l: number): number {
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = light - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(0) + 0.7152 * f(8) + 0.0722 * f(4);
}

export const ON_ACCENT_DARK = '#14151a';
export const ON_ACCENT_LIGHT = '#ffffff';
const DARK_TEXT_LUM = 0.0074;
const contrastOf = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** Contrast of the better of the two on-accent text colors against an accent, and which one it is. */
function bestOnAccent(h: number, s: number, l: number): { color: string; ratio: number } {
  const lum = hslLuminance(h, s, l);
  const light = contrastOf(lum, 1);
  const dark = contrastOf(lum, DARK_TEXT_LUM);
  return light >= dark ? { color: ON_ACCENT_LIGHT, ratio: light } : { color: ON_ACCENT_DARK, ratio: dark };
}

/** Pages the accent link text sits on, as the lightest dark surface and the darkest light surface the built-in themes use. */
const LINK_SURFACE = { light: 0.89, dark: 0.027 };
const MIN_TEXT_CONTRAST = 4.5;

/** The lightness for accent-colored text on a page of the given scheme, searched until it reaches 4.5:1. */
function linkLightness(h: number, s: number, dark: boolean): number {
  const surface = dark ? LINK_SURFACE.dark : LINK_SURFACE.light;
  let l = dark ? 74 : 36;
  while (l > 4 && l < 96 && contrastOf(hslLuminance(h, s, l), surface) < MIN_TEXT_CONTRAST + 0.05) l += dark ? 1 : -1;
  return l;
}

export interface AppliedAccent {
  h: number;
  s: number;
  l: number;
  /** Text on an accent fill: the better of near-black and white, at least 4.5:1. */
  onAccent: string;
  /** Lightness of the hover fill, moved the way that keeps `onAccent` readable. */
  hoverL: number;
  /** Link-colored text on page backgrounds, `hsl()`. */
  link: string;
}

/**
 * Everything the accent setting writes, or null when the theme supplies the accent. Lightness is
 * first clamped to 38-68 so the accent works on both schemes; when neither text color reaches 4.5:1
 * on the fill, lightness moves by the smallest step that gets there.
 */
export function appliedAccent(accent: string, dark: boolean): AppliedAccent | null {
  const base = explicitAccent(accent);
  if (!base) return null;
  const [h, s, l0] = base;
  let l = l0;
  for (let d = 0; d <= 40 && bestOnAccent(h, s, l).ratio < MIN_TEXT_CONTRAST + 0.05; d++) {
    const up = bestOnAccent(h, s, l0 + d);
    const down = bestOnAccent(h, s, l0 - d);
    if (up.ratio >= MIN_TEXT_CONTRAST + 0.05 || down.ratio >= MIN_TEXT_CONTRAST + 0.05) l = up.ratio >= down.ratio ? l0 + d : l0 - d;
  }
  const { color } = bestOnAccent(h, s, l);
  const ll = linkLightness(h, Math.max(s, dark ? 60 : 55), dark);
  return { h, s, l, onAccent: color, hoverL: color === ON_ACCENT_DARK ? l + 5 : l - 5, link: `hsl(${h} ${Math.max(s, dark ? 60 : 55)}% ${ll}%)` };
}

/** Contrast of `onAccent` against a lightness of the given accent, for tests and the hover fill. */
export function onAccentContrast(h: number, s: number, l: number, onAccent: string): number {
  return contrastOf(hslLuminance(h, s, l), onAccent === ON_ACCENT_LIGHT ? 1 : DARK_TEXT_LUM);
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

  if (window.tesseraNative?.setWindowAppearance) createEffect(() => {
    const { theme, themeName, forcedMode } = settings.store.appearance;
    const id = themeName.startsWith('builtin:') ? themeName.slice(8) : 'vanilla';
    void window.tesseraNative?.setWindowAppearance?.(id, forcedMode ?? theme).catch(console.error);
  });

  createEffect(() => {
    // A single-scheme theme (GitHub Dark Dimmed, Bearded Arc) forces its scheme, also while hovered.
    const forced = settings.themePreview() !== null ? settings.themePreviewMode() : settings.store.appearance.forcedMode;
    const t = settings.store.appearance.theme;
    const isDark = forced === 'dark' || (forced !== 'light' && (t === 'dark' || (t === 'system' && systemDark())));
    setDark(isDark);
    html.classList.toggle('theme-dark', isDark);
    html.classList.toggle('theme-light', !isDark);
    syncThemeColor();
  });

  createEffect(() => {
    const a = appliedAccent(settings.store.appearance.accent, dark());
    for (const p of ACCENT_PROPS) clearVar(p);
    if (!a) return;
    const { h, s, l } = a;
    const set = setVar;
    set('--accent-h', String(h));
    set('--accent-s', `${s}%`);
    set('--accent-l', `${l}%`);
    set('--accent', `hsl(${h} ${s}% ${l}%)`);
    set('--accent-hover', `hsl(${h} ${s}% ${a.hoverL}%)`);
    set('--accent-soft', `hsl(${h} ${s}% ${l}% / 0.14)`);
    set('--accent-link', a.link);
    set('--on-accent', a.onAccent);
  });

  createEffect(() => {
    const a = settings.store.appearance;
    // At the default the stylesheet decides, so note text follows the sidebar token and the mobile size.
    if (a.fontSize === DEFAULT_SETTINGS.appearance.fontSize) html.style.removeProperty('--font-size-text');
    else html.style.setProperty('--font-size-text', `${a.fontSize}px`);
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
