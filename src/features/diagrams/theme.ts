import type { FrameTheme } from './protocol';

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
    return getComputedStyle(probe).color;
  };
  const cs = getComputedStyle(host);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  const dark = document.documentElement.classList.contains('theme-dark') || document.body.classList.contains('theme-dark');
  const theme: FrameTheme = {
    dark,
    canvas: color('var(--dg-canvas, var(--bg-secondary))'),
    page: color('var(--dg-page, var(--bg-primary))'),
    grid: color('color-mix(in srgb, var(--text-muted) 16%, transparent)'),
    accent: color('var(--accent)'),
    accentSoft: color('color-mix(in srgb, var(--accent) 14%, transparent)'),
    text: color('var(--text-normal)'),
    muted: color('var(--text-muted)'),
    border: color('var(--border)'),
    font: v('--font-interface') || 'system-ui, sans-serif',
    mono: v('--font-mono') || 'ui-monospace, monospace',
    radius: v('--radius-m') || '6px',
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  probe.remove();
  return theme;
}
