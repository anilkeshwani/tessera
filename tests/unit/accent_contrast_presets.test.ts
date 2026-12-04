import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appliedAccent, onAccentContrast, ON_ACCENT_DARK } from '@/ui/appearance';

const manifests = ['editorial', 'instrument', 'mosaic'].map((k) => JSON.parse(readFileSync(`docs/skins/${k}/manifest.json`, 'utf8')));
// The component file needs a DOM to import, so read the stock list from its source.
const DEFAULT_ACCENTS = [...readFileSync('src/features/core/settings/accentRow.tsx', 'utf8').matchAll(/\{ name: '([^']+)', color: '(#[0-9a-f]{6})' \}/g)].map((m) => ({ name: m[1], color: m[2] }));
const presets: { name: string; color: string }[] = [
  ...DEFAULT_ACCENTS,
  ...manifests.flatMap((m) => (m.tessera?.accents ?? []) as { name: string; color: string }[]),
  { name: 'Black', color: '#000000' },
  { name: 'White', color: '#ffffff' },
  { name: 'Mid gray', color: '#777777' },
];

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function hslLum(h: number, s: number, l: number): number {
  const sat = s / 100;
  const li = l / 100;
  const a = sat * Math.min(li, 1 - li);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return li - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  const hex = '#' + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  return lum(hex);
}
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

describe('accent presets keep text readable', () => {
  it('has presets to check', () => {
    expect(DEFAULT_ACCENTS).toHaveLength(8);
    expect(presets.length).toBeGreaterThan(20);
  });

  for (const p of presets) {
    for (const dark of [false, true]) {
      it(`${p.name} ${p.color} (${dark ? 'dark' : 'light'}): on-accent, hover and link reach 4.5:1`, () => {
        const a = appliedAccent(p.color, dark)!;
        expect(a).not.toBeNull();
        const textLum = a.onAccent === ON_ACCENT_DARK ? lum('#14151a') : 1;
        expect(onAccentContrast(a.h, a.s, a.l, a.onAccent)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hslLum(a.h, a.s, a.l), textLum)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hslLum(a.h, a.s, a.hoverL), textLum), 'hover fill').toBeGreaterThanOrEqual(4.5);
        const m = /hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)/.exec(a.link)!;
        const linkLum = hslLum(+m[1], +m[2], +m[3]);
        const pages = dark ? ['#1a1b1f', '#24252a', '#2a2c31'] : ['#ffffff', '#fcfcfa', '#f3f2ee'];
        for (const bg of pages) expect(ratio(linkLum, lum(bg)), `link on ${bg}`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('moves the hover fill away from the fill under white text', () => {
    const a = appliedAccent('#a2393f', false)!;
    expect(a.onAccent).toBe('#ffffff');
    expect(a.hoverL).toBeLessThan(a.l);
  });

  it('keeps the legacy accent unset', () => {
    expect(appliedAccent('#6c5ce7', false)).toBeNull();
  });
});

describe('stock hover token', () => {
  it('darkens under the default white on-accent text', () => {
    const css = readFileSync('src/styles/tokens.css', 'utf8');
    expect(css).toMatch(/--accent-hover: hsl\(var\(--accent-h\) var\(--accent-s\) calc\(var\(--accent-l\) - 5%\)\)/);
    expect(ratio(hslLum(248, 72, 58), 1)).toBeGreaterThanOrEqual(4.5);
  });
});
