import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { cardLook, collectTokens, safeColor, safeFontStack, safePx, substitute } from '@/features/customize/themes/cardLook';
import { discoverThemes, MAX_ACCENTS, MAX_ACCENT_LABEL, MAX_ACCENT_NAME, parseAccents, parseManifest } from '@/features/customize/themes/themes';

const tokensCss = readFileSync('src/styles/tokens.css', 'utf8');
const stock = { light: collectTokens(tokensCss, 'light'), dark: collectTokens(tokensCss, 'dark') };

describe('manifest accents', () => {
  it('reads names, colors and the row label from the tessera block', () => {
    const m = parseManifest({ tessera: { accentLabel: 'Ink', accents: [{ name: 'Ultramarine', color: '#2A3CA6' }, { name: 'Oxblood', color: '#962c3a' }] } });
    expect(m.accentLabel).toBe('Ink');
    expect(m.accents).toEqual([{ name: 'Ultramarine', color: '#2a3ca6' }, { name: 'Oxblood', color: '#962c3a' }]);
  });

  it('ignores accents on a theme from the Obsidian config', () => {
    expect(parseManifest({ tessera: { accents: [{ name: 'A', color: '#112233' }] } }, { tessera: false })).toEqual({});
  });

  it('rejects colors that are not six-digit hex', () => {
    const bad = ['red', '#fff', '#12345', '#1234567', 'url(https://evil.example/x)', 'expression(alert(1))', '#12345g', 7, null, { a: 1 }, ['#112233']];
    expect(parseAccents(bad.map((color) => ({ name: 'x', color })))).toEqual([]);
  });

  it('drops entries that are not closed {name, color} objects and keeps only those two keys', () => {
    const list = parseAccents(['#112233', null, 3, [], { name: 'Ok', color: '#112233', extra: 'ignored', __proto__: { polluted: 1 } }, { color: '#445566' }, { name: '', color: '#778899' }]);
    expect(list).toEqual([{ name: 'Ok', color: '#112233' }]);
    expect(Object.keys(list[0])).toEqual(['name', 'color']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('caps the count, the name length and the label length', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ name: `Color ${i}`, color: `#${(i + 16).toString(16).padStart(2, '0')}2233` }));
    expect(parseAccents(many)).toHaveLength(MAX_ACCENTS);
    const long = parseAccents([{ name: 'N'.repeat(5000), color: '#112233' }]);
    expect(long[0].name).toHaveLength(MAX_ACCENT_NAME);
    expect(parseManifest({ tessera: { accentLabel: 'L'.repeat(5000) } }).accentLabel).toHaveLength(MAX_ACCENT_LABEL);
  });

  it('strips control characters and angle brackets from names and labels, and collapses duplicates', () => {
    const [a] = parseAccents([{ name: '<img src=x onerror=alert(1)>\u0000Deep\n  blue', color: '#112233' }]);
    expect(a.name).not.toMatch(/[<>\u0000\n]/);
    expect(parseAccents([{ name: 'A', color: '#112233' }, { name: 'B', color: '#112233' }, { name: 'a', color: '#445566' }])).toEqual([{ name: 'A', color: '#112233' }]);
    expect(parseManifest({ tessera: { accentLabel: '  <b>Signal</b> color ' } }).accentLabel).toBe('b Signal /b color');
  });

  it('treats non-array accents and non-string labels as absent', () => {
    expect(parseManifest({ tessera: { accents: 'nope', accentLabel: 7 } })).toEqual({});
    expect(parseManifest({ tessera: { accents: { 0: { name: 'A', color: '#112233' } } } }).accents).toBeUndefined();
  });

  it('exposes the built-in skins accents through theme discovery', async () => {
    const themes = await discoverThemes(new MemoryFS('v', {}));
    const by = (id: string) => themes.find((t) => t.key === `builtin:${id}`)!;
    expect(by('editorial').accentLabel).toBe('Ink');
    expect(by('editorial').accents?.map((a) => a.name)).toEqual(['Plum', 'Oxblood', 'Viridian', 'Graphite', 'Ochre']);
    expect(by('instrument').accentLabel).toBe('Signal color');
    expect(by('mosaic').accentLabel).toBe('Accent glaze');
    expect(by('flexoki').accents).toBeUndefined();
  });

  it('reads accents from a vault theme folder', async () => {
    const fs = new MemoryFS('v', {
      '.tessera/themes/Ocean/theme.css': '.theme-light{--bg-primary:#fff}',
      '.tessera/themes/Ocean/manifest.json': JSON.stringify({ tessera: { accentLabel: 'Tide', accents: [{ name: 'Kelp', color: '#2e7d32' }] } }),
    });
    const ocean = (await discoverThemes(fs)).find((t) => t.key === 'Ocean')!;
    expect(ocean.accentLabel).toBe('Tide');
    expect(ocean.accents).toEqual([{ name: 'Kelp', color: '#2e7d32' }]);
  });
});

describe('card look extraction', () => {
  it('layers the stock tokens under the theme and resolves var() chains', () => {
    const css = ':root{--accent-h:10}.theme-light{--bg-primary:#faf3e0;--text-normal:rgb(10 20 30);--accent-s:50%;--accent-l:40%;--font-text:Georgia,serif}';
    const look = cardLook(stock.light, collectTokens(css, 'light'));
    expect(look.surface).toBe('#faf3e0');
    expect(look.text).toBe('rgb(10 20 30)');
    expect(look.accent).toBe('hsl(10 50% 40%)');
    expect(look.font).toBe('"Georgia", serif');
  });

  it('keeps the schemes apart and applies shared rules first', () => {
    const css = ':root{--bg-primary:#111111}.theme-light{--bg-primary:#eeeeee}.theme-dark{--bg-primary:#222222}body.theme-dark{--text-normal:#dddddd}';
    expect(cardLook(stock.light, collectTokens(css, 'light')).surface).toBe('#eeeeee');
    const dark = cardLook(stock.dark, collectTokens(css, 'dark'));
    expect(dark.surface).toBe('#222222');
    expect(dark.text).toBe('#dddddd');
  });

  it('ignores rules scoped to descendants, attributes and states', () => {
    const css = '.theme-dark .panel{--bg-primary:#ff0000}.theme-dark[data-x]{--bg-primary:#ff0000}.theme-dark:hover{--bg-primary:#ff0000}@media (min-width:1px){.theme-dark{--bg-primary:#ff0000}}';
    expect(collectTokens(css, 'dark').size).toBe(0);
  });

  it('falls back to the stock look for hostile or unreadable values', () => {
    const hostile = [
      'url(https://evil.example/a.png)',
      'expression(alert(1))',
      'red; background: url(x)',
      '#fff url(x)',
      'var(--missing)',
      `#${'a'.repeat(400)}`,
      'calc(1px + 2px)',
      'rgb(0 0 0) url(x)',
    ];
    const base = cardLook(stock.light, null);
    for (const value of hostile) {
      const look = cardLook(stock.light, collectTokens(`.theme-light{--bg-primary:${value};--text-normal:${value};--accent:${value};--font-heading:${value}}`, 'light'));
      expect(look.text, value).toBe(base.text);
      expect(look.accent, value).toBe(base.accent);
      expect(look.font, value).toBe(base.font);
    }
  });

  it('emits only colors, bounded numbers and a rebuilt font stack', () => {
    const css = '.theme-light{--font-heading:"Newsreader", Evil Face, url(x), serif;--grout:9999px;--tile-radius:12px;--chrome-bg:#abcdef}';
    const look = cardLook(stock.light, collectTokens(css, 'light'));
    expect(look.font).toBe('"Newsreader", serif');
    expect(look.gap).toBe(cardLook(stock.light, null).gap);
    expect(look.radius).toBe(4);
    expect(look.chrome).toBe('#abcdef');
    for (const v of [look.chrome, look.side, look.surface, look.text, look.muted, look.accent, look.border, ...look.hues]) expect(safeColor(v)).toBe(v);
  });

  it('maps Obsidian names to the Tessera tokens they stand for', () => {
    const look = cardLook(stock.dark, collectTokens('.theme-dark{--background-primary:#102030;--interactive-accent:#ff8800}', 'dark'));
    expect(look.surface).toBe('#102030');
    expect(look.accent).toBe('#ff8800');
  });

  it('reads the real skin stylesheets', () => {
    const read = (id: string, scheme: 'light' | 'dark') => cardLook(stock[scheme], collectTokens(readFileSync(`docs/skins/${id}/theme.css`, 'utf8'), scheme));
    expect(read('editorial', 'light').font).toContain('"Newsreader"');
    expect(read('mosaic', 'light').font).toContain('"Bricolage Grotesque"');
    expect(read('mosaic', 'light').gap).toBeGreaterThan(0);
    expect(read('instrument', 'light').gap).toBe(0);
    expect(read('instrument', 'light').surface).toBe('#fcfcfb');
    expect(read('instrument', 'dark').surface).not.toBe(read('instrument', 'light').surface);
  });

  it('stays bounded on an oversized stylesheet', () => {
    const big = `.theme-light{--bg-primary:#123456}${'x{--a:1}'.repeat(200_000)}.theme-light{--text-normal:#654321}`;
    const t0 = Date.now();
    const tokens = collectTokens(big, 'light');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(tokens.get('--bg-primary')).toBe('#123456');
    expect(tokens.has('--text-normal')).toBe(false);
  });

  it('helpers refuse what they should', () => {
    expect(safeColor('#12345')).toBeNull();
    expect(safeColor('hsl(10 20% 30% / 0.5)')).toBe('hsl(10 20% 30% / 0.5)');
    expect(safePx('65px')).toBeNull();
    expect(safePx('8px')).toBe(8);
    expect(safeFontStack('Comic Sans, fantasy')).toBeNull();
    expect(substitute('var(--a)', new Map([['--a', 'var(--a)']]))).toBeNull();
    expect(substitute('var(--x, 4px)', new Map())).toBe('4px');
  });
});
