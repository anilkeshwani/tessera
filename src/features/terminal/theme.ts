import type { ITheme } from '@xterm/xterm';
import { formatColor, parseColor } from '@/ui/mermaidTheme';

/** The terminal's colors as CSS expressions over the app's tokens. */
export function themeExpressions(dark: boolean): Record<string, string> {
  const bright = (name: string) => `color-mix(in srgb, var(--color-${name}) 80%, var(--text-normal))`;
  return {
    background: 'var(--tile-bg)',
    foreground: 'var(--text-normal)',
    cursor: 'var(--accent)',
    cursorAccent: 'var(--tile-bg)',
    selectionBackground: 'var(--text-selection)',
    scrollbarSliderBackground: 'var(--scrollbar-thumb)',
    scrollbarSliderHoverBackground: 'var(--scrollbar-thumb-hover)',
    scrollbarSliderActiveBackground: 'var(--scrollbar-thumb-hover)',
    // "White" is usually meant as readable text, so on a light page it maps to a dark gray.
    black: dark ? 'var(--bg-tertiary)' : 'var(--text-normal)',
    white: dark ? 'var(--text-normal)' : 'var(--text-muted)',
    brightBlack: 'var(--text-faint)',
    brightWhite: 'var(--text-normal)',
    red: 'var(--color-red)',
    green: 'var(--color-green)',
    yellow: 'var(--color-yellow)',
    blue: 'var(--color-blue)',
    magenta: 'var(--color-purple)',
    cyan: 'var(--color-cyan)',
    brightRed: bright('red'),
    brightGreen: bright('green'),
    brightYellow: bright('yellow'),
    brightBlue: bright('blue'),
    brightMagenta: bright('purple'),
    brightCyan: bright('cyan'),
  };
}

/** Resolves the theme, font and size against `host`, which must be in the document. */
export function readAppearance(host: HTMLElement): { theme: ITheme; fontFamily: string; fontSize: number } {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;font-family:var(--font-mono);font-size:var(--font-size-ui)';
  host.append(probe);
  const cs = getComputedStyle(probe);
  const theme: Record<string, string> = {};
  for (const [key, value] of Object.entries(themeExpressions(document.documentElement.classList.contains('theme-dark')))) {
    // xterm reads only hex and rgb(), so the browser resolves variables and mixes first.
    probe.style.color = value;
    const c = parseColor(cs.color);
    if (c) theme[key] = formatColor(c);
  }
  const out = { theme: theme as ITheme, fontFamily: cs.fontFamily, fontSize: parseFloat(cs.fontSize) || 13 };
  probe.remove();
  return out;
}
