import { describe, expect, it } from 'vitest';
import { BUILTIN_THEME_META } from '@/ui/themeCatalog';
import { MemoryFS } from '@/core/fs/memory';
import { BUILTIN_THEMES } from '@/features/customize/themes/builtin';
import { COMPAT_CSS, bridgeFor, VAR_PAIRS } from '@/features/customize/themes/compat';
import { discoverThemes, prepareCss } from '@/features/customize/themes/themes';
import { declaredVars, isSafeName } from '@/features/customize/shared';
import { canSanitize, countImports, sanitizeCss, unsafeReference } from '@/features/customize/cssSanitize';

// WCAG 2.x relative luminance and contrast ratio.
function lum([r, g, b]: number[]): number {
  const f = (v: number) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
function hslToRgb(h: number, s: number, l: number): number[] {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}
function parseColor(value: string, hue: number): number[] | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16));
  const hsl = /^hsl\(var\(--accent-h\) (\d+)% (\d+)%\)$/.exec(value);
  if (hsl) return hslToRgb(hue, Number(hsl[1]), Number(hsl[2]));
  return null;
}
/** Declarations of every rule whose selector list names `selector`, later rules winning. */
function block(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!m[1].split(',').map((x) => x.trim()).includes(selector)) continue;
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}

// The accent hues offered by the appearance tab's swatches, plus a sweep of the color wheel.
const HUES = [248, 218, 181, 144, 34, 4, 330, 220, ...Array.from({ length: 24 }, (_, i) => i * 15)];

// The palette themes are checked against their own colors in tests/e2e/themes_fonts.spec.ts.
const ACCENT_TINTED = new Set(['paper', 'contrast', 'dusk']);
const cssOf = async (id: string) => BUILTIN_THEMES.find((t) => t.id === id)!.load();

describe('built-in themes: WCAG AA contrast', () => {
  for (const theme of BUILTIN_THEMES.filter((t) => ACCENT_TINTED.has(t.id))) {
    for (const scheme of ['.theme-light', '.theme-dark'] as const) {
      it(`${theme.name} ${scheme}`, async () => {
        const vars = block(await theme.load(), scheme);
        const min = theme.id === 'contrast' ? 7 : 4.5;
        for (const hue of HUES) {
          const color = (name: string) => {
            const rgb = parseColor(vars[name] ?? '', hue);
            expect(rgb, `${name} must be a hex or accent-hue hsl color`).not.toBeNull();
            return rgb!;
          };
          for (const bgName of ['--bg-primary', '--bg-secondary', '--code-bg']) {
            const bg = color(bgName);
            for (const fg of ['--text-normal', '--text-muted', '--text-accent', '--text-error', '--text-success', '--text-warning']) {
              const need = theme.id === 'contrast' && fg !== '--text-normal' && fg !== '--text-muted' ? 4.5 : fg === '--text-muted' || fg === '--text-normal' ? min : 4.5;
              expect(ratio(color(fg), bg), `${fg} on ${bgName} at hue ${hue}`).toBeGreaterThanOrEqual(need);
            }
          }
          // Faint text is for placeholders and disabled labels, which WCAG exempts; keep it at 3:1.
          for (const bgName of ['--bg-primary', '--bg-secondary']) expect(ratio(color('--text-faint'), color(bgName)), `--text-faint on ${bgName}`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
  it('high contrast also keeps the extended colors readable', async () => {
    const css = await cssOf('contrast');
    for (const scheme of ['.theme-light', '.theme-dark']) {
      const vars = block(css, scheme);
      const bgc = parseColor(vars['--bg-primary'], 0)!;
      for (const name of ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink']) {
        expect(ratio(parseColor(vars[`--color-${name}`], 0)!, bgc), `${scheme} --color-${name}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('every theme defines the full text and surface set for each scheme it supports', async () => {
    const need = ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--text-normal', '--text-muted', '--text-faint', '--text-accent', '--border', '--code-bg', '--chrome-bg', '--tile-border', '--tab-active-bg'];
    for (const t of BUILTIN_THEMES) {
      const css = await t.load();
      const meta = BUILTIN_THEME_META.find((m) => m.id === t.id)!;
      for (const mode of meta.modes) for (const n of need) expect(block(css, `.theme-${mode}`)[n], `${t.id} ${mode} ${n}`).toBeTruthy();
    }
  });
});

describe('stylesheet preparation', () => {
  it('refuses a stylesheet when the CSSOM API is missing (node has none)', () => {
    expect(canSanitize()).toBe(false);
    expect(sanitizeCss('a { color: red }')).toBeNull();
    expect(prepareCss('.theme-dark { --background-primary: #000 }')).toEqual({ css: '', removed: [], refused: true });
  });

  it('classifies references the way the parser reads them', () => {
    for (const bad of ['url(https://x.test/a.png)', 'url("//x.test/a")', "url('rel/a.png')", 'u\\72l(https://x.test)', 'url(/* c */https://x.test)', 'image-set("a.png" 1x)', 'image-set(var(--u) 1x)', 'src("https://x")', 'url(blob:abc)', 'url(data:image/png;base64,AAAA)', 'image-set("data:image/png;base64,AAAA" 1x)', `image-set("'data:x' https://x.test/a" 1x)`, 'url("data:x") url("https://x.test")', 'url("https://x.test/*") /* */', 'var(--a) u\\72l("https://x.test")', `'url("data:' url(https://x.test/a) '")'`, `"url('data:" url("https://x.test")`, 'URL("https://x.test")', 'url( "data:x")', '/* url("data: */ url(https://x.test) /* ") */', '-webkit-image-set(url("data:x") 1x)']) {
      expect(unsafeReference(bad), bad).not.toBeNull();
    }
    for (const ok of ['url("data:font/woff2;base64,AAAA")', 'url("data:image/png;base64,AAAA") no-repeat, url("data:image/png;base64,BBBB")', 'red', `"url(https://not-a-fetch.test)"`, `'image-set(x)' "y"`, 'my-url(1px)', 'curl(2)', 'URL("data:image/png;base64,AA")', 'var(--x)', 'calc(1px + 2px)']) {
      expect(unsafeReference(ok), ok).toBeNull();
    }
  });

  it('counts escaped and comment-split @import for the warning', () => {
    expect(countImports('@import url(a); @\\69mport "b"; @IMPORT /* x */ "c";')).toBe(3);
  });

  it('finds declared custom properties and ignores comments and uses', () => {
    const vars = declaredVars('/* --old: 1 */ .a { --one: 1; color: var(--two); } .b{--three :2}');
    expect([...vars].sort()).toEqual(['--one', '--three']);
  });

  it('accepts plain names only', () => {
    expect(isSafeName('My theme')).toBe(true);
    for (const bad of ['', '.hidden', 'a/b', '../x', 'a\\b', ' pad']) expect(isSafeName(bad)).toBe(false);
  });
});

describe('Obsidian variable compatibility', () => {
  it('aliases the common Obsidian names to Tessera tokens on :root', () => {
    for (const name of ['--background-primary', '--background-secondary', '--text-muted', '--interactive-accent', '--font-text-size', '--color-base-00', '--size-4-4']) {
      if (name === '--text-muted') continue; // shared name, needs no alias
      expect(COMPAT_CSS, name).toContain(`${name}:`);
    }
    expect(COMPAT_CSS).toContain('--background-primary: var(--bg-primary);');
    expect(COMPAT_CSS).toContain('--interactive-accent: var(--accent);');
    expect(COMPAT_CSS).toContain('--font-text-size: var(--font-size-text);');
  });

  it('never makes a name reference itself or its partner on the same element', () => {
    // Forward aliases live on :root; reverse bridges live on body.theme-*. A bridge is only emitted for
    // names the stylesheet declares, so the two sets cannot both define one pair on one element.
    const root = COMPAT_CSS.slice(COMPAT_CSS.indexOf(':root'));
    for (const p of VAR_PAIRS) expect(root).not.toContain(`${p.tessera}: var(${p.obsidian})`);
    expect(bridgeFor('.theme-dark { --text-normal: #fff; }')).toBe('');
  });

  it('bridges only the declared Obsidian variables, back onto Tessera tokens', () => {
    const bridge = bridgeFor('.theme-dark { --background-primary: #111; --interactive-accent: #f0f; --font-text-size: 20px; }');
    expect(bridge).toContain('body.theme-dark');
    expect(bridge).toContain('--bg-primary: var(--background-primary);');
    expect(bridge).toContain('--accent: var(--interactive-accent);');
    expect(bridge).not.toContain('--bg-secondary');
    // --font-text-size is set inline by the appearance settings, so it only maps forward.
    expect(bridge).not.toContain('--font-size-text');
  });

  it('bridges the neutral ramp onto surfaces and text', () => {
    const bridge = bridgeFor(':root { --color-base-00: #101010; --color-base-100: #eee; }');
    expect(bridge).toContain('--bg-primary: var(--color-base-00);');
    expect(bridge).toContain('--text-normal: var(--color-base-100);');
  });
});

describe('theme discovery', () => {
  it('uses manifest names without changing storage keys and falls back for missing names', async () => {
    const themes = await discoverThemes(new MemoryFS('names', {
      '.tessera/themes/atlas/theme.css': ':root{}',
      '.tessera/themes/atlas/manifest.json': JSON.stringify({ name: '  Field atlas  ' }),
      '.tessera/themes/empty/theme.css': ':root{}',
      '.tessera/themes/empty/manifest.json': JSON.stringify({ name: '  ' }),
      '.tessera/themes/invalid/theme.css': ':root{}',
      '.tessera/themes/invalid/manifest.json': JSON.stringify({ name: 42 }),
      '.tessera/themes/missing/theme.css': ':root{}',
      '.obsidian/themes/reference/theme.css': ':root{}',
      '.obsidian/themes/reference/manifest.json': JSON.stringify({ name: 'Reference palette' }),
    }));
    expect(Object.fromEntries(themes.filter((t) => t.source !== 'builtin').map((t) => [t.key, t.name]))).toEqual({
      atlas: 'Field atlas', empty: 'empty', invalid: 'invalid', missing: 'missing', 'obsidian:reference': 'Reference palette',
    });
  });

  const files = {
    '.tessera/themes/Folder theme/theme.css': '.theme-dark{--bg-primary:#000}',
    '.tessera/themes/Folder theme/manifest.json': JSON.stringify({ name: 'Folder theme', version: '1.2.0', author: 'Ada' }),
    '.tessera/themes/Flat.css': '.theme-dark{--bg-primary:#111}',
    '.tessera/themes/Broken/manifest.json': '{not json',
    '.tessera/themes/Broken/theme.css': 'body{}',
    '.obsidian/themes/Minimal/theme.css': '.theme-dark{--background-primary:#222}',
    '.obsidian/themes/Minimal/manifest.json': JSON.stringify({ name: 'Minimal', version: '9.9.9' }),
    '.obsidian/themes/Nocss/manifest.json': '{}',
  };

  it('lists built-ins, vault themes and read-only Obsidian themes with source keys', async () => {
    const themes = await discoverThemes(new MemoryFS('t', files));
    expect(themes.filter((t) => t.source === 'builtin').map((t) => t.key)).toEqual(BUILTIN_THEME_META.map((m) => `builtin:${m.id}`));
    const byKey = Object.fromEntries(themes.map((t) => [t.key, t]));
    expect(byKey['Folder theme']).toMatchObject({ source: 'vault', author: 'Ada', version: '1.2.0' });
    expect(byKey['Flat'].source).toBe('vault');
    expect(byKey['Broken'].source).toBe('vault'); // unreadable manifest is ignored, the stylesheet still loads
    expect(byKey['obsidian:Minimal']).toMatchObject({ source: 'obsidian', version: '9.9.9' });
    expect(byKey['obsidian:Nocss']).toBeUndefined();
    expect(await byKey['Folder theme'].load()).toContain('#000');
    expect(await byKey['obsidian:Minimal'].load()).toContain('--background-primary');
  });

  it('returns only built-ins for a vault without theme folders', async () => {
    const themes = await discoverThemes(new MemoryFS('empty'));
    expect(themes).toHaveLength(BUILTIN_THEMES.length);
  });
});
