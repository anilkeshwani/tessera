// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { mergeLayout } from '@/core/skin/layout';
import { MOSAIC_CHROME } from '@/core/skin/mosaic';
import { discoverThemes } from '@/features/customize/themes/themes';

const SKINS = ['editorial', 'instrument', 'mosaic'];
const read = (skin: string, file: string) => readFileSync(join(process.cwd(), 'docs/skins', skin, file), 'utf8');

/** Custom properties a stylesheet declares per selector block, as the cascade would see them. */
function tokens(css: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sel = m[1].trim();
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) (out[sel] ??= {})[d[1]] = d[2].trim();
  }
  return out;
}

describe('docs/skins example folders', () => {
  it('uses the Mosaic chrome colors for the native window and the initial document', () => {
    const css = tokens(read('mosaic', 'theme.css'));
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    for (const scheme of ['light', 'dark'] as const) {
      expect(css[`.theme-${scheme}`]['--chrome-bg']).toBe(MOSAIC_CHROME[scheme]);
      expect(html).toContain(MOSAIC_CHROME[scheme]);
    }
  });

  for (const skin of SKINS) {
    it(`${skin}: loading the folder as a vault theme matches the built-in`, async () => {
      const fs = new MemoryFS('v', {
        [`.tessera/themes/Copy/theme.css`]: read(skin, 'theme.css'),
        [`.tessera/themes/Copy/manifest.json`]: read(skin, 'manifest.json'),
      });
      const themes = await discoverThemes(fs);
      const vault = themes.find((t) => t.key === 'Copy')!;
      const builtin = themes.find((t) => t.key === `builtin:${skin}`)!;
      expect(builtin, `builtin:${skin} exists`).toBeTruthy();
      expect(tokens(await vault.load())).toEqual(tokens(await builtin.load()));
      expect(mergeLayout(vault.layout)).toEqual(mergeLayout(builtin.layout));
      expect(vault.fonts).toEqual(builtin.fonts);
      expect(vault.modes).toEqual(builtin.modes);
      expect(Object.keys(vault.layout ?? {}).length).toBeGreaterThan(0);
    });

    it(`${skin}: the stylesheet sets tokens only`, () => {
      // A reduced-motion media query around token blocks is allowed.
      const css = read(skin, 'theme.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(prefers-reduced-motion: reduce\)\s*\{/g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        for (const sel of m[1].split(',').map((s) => s.trim())) expect(sel).toMatch(/^(:root|\.theme-(light|dark)|body\.theme-(light|dark))$/);
        const decls = m[2].split(';').map((d) => d.trim()).filter(Boolean);
        for (const d of decls) expect(d).toMatch(/^--[\w-]+\s*:/);
      }
    });
  }
});
