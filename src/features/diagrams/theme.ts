import type { FrameTheme } from './protocol';

/**
 * `color-mix()` resolves to `color(srgb r g b / a)`, which the engine's color parser does not read;
 * it reads `rgb()` and `rgba()`.
 */
export function toRgb(c: string): string {
  const m = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.e-]+))?\s*\)$/.exec(c.trim());
  if (!m) return c;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => Math.round(Math.min(1, Math.max(0, Number(x))) * 255));
  const a = m[4] === undefined ? 1 : Number(m[4]);
  return a >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
}

/**
 * Resolves the app's theme tokens to concrete colors for the frame, which cannot read the app's
 * CSS variables across the origin boundary. A probe element inherits the tokens from `near`.
 */
export function readFrameTheme(near: Element): FrameTheme {
  const host = near.parentElement ?? document.body;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  host.appendChild(probe);
  const color = (css: string) => {
    probe.style.color = '';
    probe.style.color = css;
    return toRgb(getComputedStyle(probe).color);
  };
  const cs = getComputedStyle(host);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  const dark = document.documentElement.classList.contains('theme-dark') || document.body.classList.contains('theme-dark');
  const theme: FrameTheme = {
    dark,
    canvas: color('var(--dg-canvas, var(--bg-secondary))'),
    page: color('var(--dg-page, var(--bg-primary))'),
    grid: color(`color-mix(in srgb, var(--text-muted) ${dark ? 10 : 14}%, transparent)`),
    accent: color('var(--accent)'),
    accentSoft: color('color-mix(in srgb, var(--accent) 14%, transparent)'),
    text: color('var(--text-normal)'),
    muted: color('var(--text-muted)'),
    border: color('var(--border)'),
    font: v('--font-interface') || 'system-ui, sans-serif',
    mono: v('--font-mono') || 'ui-monospace, monospace',
    radius: v('--radius-m') || '6px',
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    // A raised surface and the body text, so shapes without colors of their own sit on the page
    // as cards in the dark scheme instead of black holes.
    shapeFill: color('color-mix(in srgb, var(--dg-page, var(--bg-primary)) 90%, var(--text-normal))'),
    shapeLine: color('color-mix(in srgb, var(--text-normal) 82%, var(--dg-page, var(--bg-primary)))'),
  };
  probe.remove();
  return theme;
}
