import { createEffect, createSignal, onCleanup } from 'solid-js';
import type { SettingsStore } from '@/core/settings';
import type { Platform } from '@/platform/platform';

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

/**
 * Applies appearance settings to `<html>`: theme class, accent HSL variables, fonts and sizes.
 * Must run inside a reactive root; re-applies whenever the settings change.
 */
export function applyAppearance(settings: SettingsStore): void {
  const html = document.documentElement;
  const [systemDark, setSystemDark] = createSignal(darkQuery().matches);
  const mq = darkQuery();
  const onMq = () => setSystemDark(mq.matches);
  mq.addEventListener('change', onMq);
  onCleanup(() => mq.removeEventListener('change', onMq));

  createEffect(() => {
    const t = settings.store.appearance.theme;
    const dark = t === 'dark' || (t === 'system' && systemDark());
    html.classList.toggle('theme-dark', dark);
    html.classList.toggle('theme-light', !dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#17181b' : '#f4f4f2');
  });

  createEffect(() => {
    const hsl = hexToHsl(settings.store.appearance.accent);
    if (!hsl) return;
    html.style.setProperty('--accent-h', String(hsl[0]));
    html.style.setProperty('--accent-s', `${hsl[1]}%`);
    // Very light or very dark accents lose contrast on both themes, so clamp lightness.
    html.style.setProperty('--accent-l', `${Math.max(38, Math.min(68, hsl[2]))}%`);
  });

  createEffect(() => {
    const a = settings.store.appearance;
    html.style.setProperty('--font-size-text', `${a.fontSize}px`);
    const font = (v: string, varName: string) => (v.trim() ? html.style.setProperty(varName, `${v}, var(${varName}-default)`) : html.style.removeProperty(varName));
    font(a.interfaceFont, '--font-interface');
    font(a.textFont, '--font-text');
    font(a.monoFont, '--font-mono');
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
