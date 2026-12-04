import { describe, expect, it } from 'vitest';
import {
  contrast, deriveMermaidTheme, ensureContrast, formatColor, isDark, mix, parseColor, pickLabel, MIN_CONTRAST,
  type MermaidToken, type Rgba,
} from '@/ui/mermaidTheme';

const c = (s: string): Rgba => parseColor(s)!;

describe('parseColor and formatColor', () => {
  it('normalizes hex to lowercase #rrggbb', () => {
    expect(formatColor(c('#ABC'))).toBe('#aabbcc');
    expect(formatColor(c(' #DCDDE1 '))).toBe('#dcdde1');
  });
  it('reads rgb in both syntaxes and keeps alpha', () => {
    expect(formatColor(c('rgb(31, 32, 36)'))).toBe('#1f2024');
    expect(formatColor(c('rgb(0 0 0 / 0.5)'))).toBe('rgba(0, 0, 0, 0.5)');
  });
  it('reads hsl, color(srgb) and color-mix', () => {
    expect(formatColor(c('hsl(0 100% 50%)'))).toBe('#ff0000');
    expect(formatColor(c('color(srgb 1 0.5 0)'))).toBe('#ff8000');
    expect(formatColor(c('color-mix(in srgb, #ff0000 70%, #ffffff)'))).toBe('#ff4d4d');
    expect(formatColor(c('color-mix(in srgb, color-mix(in srgb, #000 50%, #fff) 50%, #fff)'))).toBe('#bfbfbf');
  });
  it('returns null for unknown syntax', () => {
    expect(parseColor('oklch(0.5 0.1 200)')).toBeNull();
    expect(parseColor('')).toBeNull();
  });
});

describe('dark detection', () => {
  it('follows background luminance', () => {
    expect(isDark(c('#1b1c1f'))).toBe(true);
    expect(isDark(c('#100f0f'))).toBe(true);
    expect(isDark(c('#ffffff'))).toBe(false);
    expect(isDark(c('#fffcf0'))).toBe(false);
  });
});

describe('contrast helpers', () => {
  it('computes WCAG ratios', () => {
    expect(contrast(c('#000'), c('#fff'))).toBeCloseTo(21, 5);
    expect(contrast(c('#777'), c('#777'))).toBeCloseTo(1, 5);
  });
  it('pulls a fill toward the anchor until the label passes, staying as close as possible', () => {
    const bg = c('#1b1c1f');
    const label = c('#dcdde1');
    const yellow = mix(c('#e6c14a'), bg, 0.55);
    expect(contrast(yellow, label)).toBeLessThan(4.5);
    const fixed = ensureContrast(yellow, label, bg);
    expect(contrast(fixed, label)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrast(fixed, label)).toBeLessThan(MIN_CONTRAST + 0.1);
  });
  it('leaves passing fills alone', () => {
    const f = c('#cccccc');
    expect(ensureContrast(f, c('#111'), c('#fff'))).toEqual(f);
  });
  it('picks the first label that reads on every fill', () => {
    const fills = [c('#202020'), c('#303030')];
    expect(pickLabel(fills, [c('#000000'), c('#ffffff')])).toEqual(c('#ffffff'));
    expect(pickLabel([c('#eeeeee')], [c('#111111'), c('#ffffff')])).toEqual(c('#111111'));
  });
});

const DEFAULT_DARK: Partial<Record<MermaidToken, string>> = {
  '--bg-primary': '#1b1c1f', '--bg-secondary': '#151618', '--bg-tertiary': '#26272b', '--border': '#2e2f34', '--border-strong': '#3e4046',
  '--text-normal': '#dcdde1', '--text-muted': '#9a9ca4', '--text-faint': '#686a72', '--text-accent': 'hsl(248 85% 74%)', '--accent': 'hsl(248 72% 63%)',
  '--color-red': '#ff6b6b', '--color-orange': '#f2994a', '--color-yellow': '#e6c14a', '--color-green': '#4cc38a',
  '--color-cyan': '#3ec6d6', '--color-blue': '#5aa2ff', '--color-purple': '#a78bfa', '--color-pink': '#f06fb5',
};

function derive(tokens: Partial<Record<MermaidToken, string>>) {
  return deriveMermaidTheme((t) => (tokens[t] ? parseColor(tokens[t]!) : null), 'Inter');
}

describe('deriveMermaidTheme', () => {
  const dark = derive(DEFAULT_DARK);
  const v = dark.themeVariables as Record<string, string>;
  it('uses lowercase hex and detects the dark scheme', () => {
    expect(dark.darkMode).toBe(true);
    expect(v.textColor).toBe('#dcdde1');
    expect(v.background).toBe('#1b1c1f');
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string' && val.startsWith('#')) expect(val, k).toMatch(/^#[0-9a-f]{6}$/);
  });
  it('gives every pie slice, scale and branch fill at least 4.5:1 against its label', () => {
    for (let i = 1; i <= 12; i++) expect(contrast(c(v[`pie${i}`]), c(v.pieSectionTextColor)), `pie${i}`).toBeGreaterThanOrEqual(4.5);
    for (let i = 0; i < 12; i++) expect(contrast(c(v[`cScale${i}`]), c(v[`cScaleLabel${i}`])), `cScale${i}`).toBeGreaterThanOrEqual(4.5);
    for (let i = 0; i < 8; i++) {
      expect(contrast(c(v[`git${i}`]), c(v[`gitBranchLabel${i}`])), `git${i}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c(v[`fillType${i}`]), c(v.textColor)), `fillType${i}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(c(v.primaryColor), c(v.primaryTextColor))).toBeGreaterThanOrEqual(4.5);
    for (let i = 1; i <= 4; i++) expect(contrast(c(v[`quadrant${i}Fill`]), c(v[`quadrant${i}TextFill`]))).toBeGreaterThanOrEqual(4.5);
  });
  it('keeps the twelve pie colors distinct', () => {
    const pies = Array.from({ length: 12 }, (_, i) => v[`pie${i + 1}`]);
    expect(new Set(pies).size).toBe(12);
  });
  it('passes the xy chart palette as a comma string', () => {
    const xy = dark.themeVariables.xyChart as { plotColorPalette: string };
    expect(xy.plotColorPalette.split(',')).toHaveLength(8);
  });
  it('falls back to light defaults when tokens are missing', () => {
    const light = derive({});
    expect(light.darkMode).toBe(false);
    expect((light.themeVariables as Record<string, string>).textColor).toBe('#1f2024');
  });
  it('swaps in near-white text when the theme text does not read on the background', () => {
    const bad = derive({ ...DEFAULT_DARK, '--text-normal': '#2a2b2e' });
    const t = (bad.themeVariables as Record<string, string>).textColor;
    expect(contrast(c(t), c('#1b1c1f'))).toBeGreaterThanOrEqual(4.5);
  });
});
