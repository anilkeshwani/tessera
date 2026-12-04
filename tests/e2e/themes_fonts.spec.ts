import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// For every built-in palette theme and variant: palette colors, WCAG contrast, screenshots for review.
// Screenshots go to THEME_SHOTS_DIR (default $TMPDIR/theme-shots).
const SHOTS = process.env.THEME_SHOTS_DIR ?? join(process.env.TMPDIR ?? '/tmp', 'theme-shots');
mkdirSync(SHOTS, { recursive: true });

test.use({ viewport: { width: 1440, height: 900 } });

// Hex values come from the published palettes (see docs/THIRD_PARTY_THEMES_AND_FONTS.md).
const VARIANTS = [
  { id: 'flexoki', scheme: 'light', bg: '#FFFCF0', text: '#100F0F', accent: '#205EA6' },
  { id: 'flexoki', scheme: 'dark', bg: '#100F0F', text: '#CECDC3', accent: '#4385BE' },
  { id: 'github', scheme: 'light', bg: '#ffffff', text: '#1f2328', accent: '#0969da' },
  { id: 'github', scheme: 'dark', bg: '#0d1117', text: '#f0f6fc', accent: '#1f6feb' },
  { id: 'github-dark-dimmed', scheme: 'dark', bg: '#212830', text: '#d1d7e0', accent: '#316dca' },
  { id: 'bearded-arc', scheme: 'dark', bg: '#1c2433', text: '#d0d7e4', accent: '#69C3FF' },
  { id: 'bearded-arc-eolstorm', scheme: 'dark', bg: '#222A38', text: '#d8dde7', accent: '#69C3FF' },
  { id: 'bearded-arc-blueberry', scheme: 'dark', bg: '#111422', text: '#bcc1dc', accent: '#69C3FF' },
  { id: 'bearded-arc-eggplant', scheme: 'dark', bg: '#181421', text: '#c8c1d9', accent: '#69C3FF' },
  { id: 'bearded-arc-reversed', scheme: 'dark', bg: '#121721', text: '#c5cdde', accent: '#69C3FF' },
  { id: 'catppuccin', scheme: 'light', bg: '#eff1f5', text: '#4c4f69', accent: '#8839ef' },
  { id: 'catppuccin', scheme: 'dark', bg: '#1e1e2e', text: '#cdd6f4', accent: '#cba6f7' },
  { id: 'catppuccin-frappe', scheme: 'dark', bg: '#303446', text: '#c6d0f5', accent: '#ca9ee6' },
  { id: 'catppuccin-macchiato', scheme: 'dark', bg: '#24273a', text: '#cad3f5', accent: '#c6a0f6' },
  { id: 'border', scheme: 'light', bg: '#ffffff', text: '#1f2330', accent: '#4f5fe0' },
  { id: 'border', scheme: 'dark', bg: '#1a1d27', text: '#e4e7f2', accent: '#7c8cf8' },
] as const;

// Themes with a single variant force their scheme, so the test sets the opposite base scheme.
const SINGLE = new Set(['github-dark-dimmed', 'bearded-arc', 'bearded-arc-eolstorm', 'bearded-arc-blueberry', 'bearded-arc-eggplant', 'bearded-arc-reversed', 'catppuccin-frappe', 'catppuccin-macchiato']);

const NOTE = `---
tags: [design, review]
status: draft
---
# Theme sample

A paragraph with **bold**, *italic*, ==highlight==, \`inline code\` and a [[Theme sample|wikilink]]. #tag-one A [web link](https://example.com).

\`\`\`ts
// A comment
interface Point { x: number; label: string }
const greet = (name: string): string => \`hi \${name}\`;
async function main(p: Point) {
  if (p.x > 3 && /re+gex/.test("str")) { return null; }
  return true;
}
\`\`\`

> [!note] A callout
> Callouts take the theme colors too.

> [!warning] Careful
> Warning callout.

## Lists and tasks

- First item
- Second item
- [x] Done task
- [ ] Open task

| Name | Value |
| --- | --- |
| Alpha | 1 |
| Beta | 2 |
`;

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('Theme sample.md', n);
  }, NOTE);
}

const openNote = async (page: Page, mode: 'live' | 'source' | 'reading') => {
  await page.evaluate((m) => window.__tessera!.workspace.openFile('Theme sample.md', { state: { mode: m } }), mode);
  await page.waitForSelector(mode === 'reading' ? '.md-reading .md-section:not(.is-empty)' : '.cm-content');
  await page.waitForTimeout(700);
};

async function applyTheme(page: Page, id: string, scheme: string): Promise<void> {
  await page.evaluate(([i, s]) => {
    const st = window.__tessera!.settings;
    st.set('appearance', 'theme', s as 'light');
    st.set('appearance', 'themeName', `builtin:${i}`);
  }, [id, scheme]);
  await page.waitForFunction((i) => (document.getElementById('tessera-theme')?.textContent ?? '').length > 100 && window.__tessera!.settings.store.appearance.themeName === `builtin:${i}`, id);
  await page.waitForTimeout(300);
}

type Rgb = [number, number, number];
const lum = ([r, g, b]: Rgb) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hexRgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const near = (a: Rgb, b: Rgb) => a.every((v, i) => Math.abs(v - b[i]) <= 1);

/** Computed colors as rgb triples, read through probe elements so `var()` and `color-mix()` resolve. */
async function colors(page: Page, props: string[]): Promise<Record<string, Rgb>> {
  return page.evaluate((names) => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);
    const cv = document.createElement('canvas').getContext('2d')!;
    const out: Record<string, Rgb> = {};
    for (const n of names) {
      probe.style.color = `var(${n})`;
      cv.clearRect(0, 0, 1, 1);
      cv.fillStyle = '#000';
      cv.fillStyle = getComputedStyle(probe).color;
      cv.fillRect(0, 0, 1, 1);
      const d = cv.getImageData(0, 0, 1, 1).data;
      out[n] = [d[0], d[1], d[2]];
    }
    probe.remove();
    return out;
  }, props);
}

/** First opaque background color walking up from an element. */
const paintedBg = (page: Page, selector: string): Promise<Rgb> =>
  page.evaluate((sel) => {
    let el = document.querySelector(sel) as HTMLElement | null;
    while (el) {
      const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor);
      if (m) {
        const p = m[1].split(/[ ,/]+/).map(Number);
        if (p.length < 4 || p[3] === 1) return [p[0], p[1], p[2]] as Rgb;
      }
      el = el.parentElement;
    }
    return [255, 255, 255] as Rgb;
  }, selector);

const cssColor = (page: Page, selector: string, prop: 'color' | 'backgroundColor'): Promise<Rgb> =>
  page.evaluate(([sel, p]) => {
    const el = document.querySelector(sel)!;
    const v = (getComputedStyle(el) as unknown as Record<string, string>)[p];
    const cv = document.createElement('canvas').getContext('2d')!;
    cv.fillStyle = v;
    cv.fillRect(0, 0, 1, 1);
    const d = cv.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]] as Rgb;
  }, [selector, prop] as const);

for (const v of VARIANTS) {
  test(`${v.id} ${v.scheme}: palette, contrast and screenshots`, async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop layout');
    test.setTimeout(120_000);
    await boot(page);
    const base = `${v.id}-${v.scheme}`;
    // A single-variant theme must force its scheme even when the base setting says light.
    await applyTheme(page, v.id, SINGLE.has(v.id) ? 'light' : v.scheme);
    await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${v.scheme}`));
    await openNote(page, 'live');

    // (a) computed colors match the palette
    const bg = await paintedBg(page, '.cm-content');
    expect(near(bg, hexRgb(v.bg)), `note background ${bg} vs ${v.bg}`).toBe(true);
    const text = await cssColor(page, '.cm-content', 'color');
    expect(near(text, hexRgb(v.text)), `text ${text} vs ${v.text}`).toBe(true);
    const tok = await colors(page, ['--accent', '--text-muted', '--text-accent', '--code-bg', '--on-accent', '--syntax-keyword', '--syntax-string', '--syntax-number', '--syntax-comment', '--syntax-function', '--syntax-type', '--syntax-property', '--syntax-regexp', '--syntax-operator', '--syntax-tag', '--syntax-attr', '--syntax-attrval', '--syntax-atom', '--syntax-special']);
    expect(near(tok['--accent'], hexRgb(v.accent)), `accent ${tok['--accent']} vs ${v.accent}`).toBe(true);

    // (b) contrast
    expect(ratio(text, bg), 'body text on background').toBeGreaterThanOrEqual(4.5);
    expect(ratio(tok['--text-muted'], bg), 'muted text on background').toBeGreaterThanOrEqual(3);
    expect(ratio(tok['--text-accent'], bg), 'link on background').toBeGreaterThanOrEqual(4.5);
    expect(ratio(tok['--on-accent'], tok['--accent']), 'text on accent fill').toBeGreaterThanOrEqual(3);
    for (const [name, rgb] of Object.entries(tok)) {
      if (name.startsWith('--syntax-')) expect(ratio(rgb, tok['--code-bg']), `${name} on code background`).toBeGreaterThanOrEqual(3);
    }
    await page.screenshot({ path: join(SHOTS, `${base}-live.png`) });

    await openNote(page, 'reading');
    await expect(page.locator('.md-reading .tok-keyword').first()).toBeAttached({ timeout: 15_000 });
    const rendered = await page.evaluate(() => {
      const pre = document.querySelector('.md-reading pre') as HTMLElement;
      const parse = (s: string) => (/rgba?\(([^)]+)\)/.exec(s)![1].split(/[ ,/]+/).slice(0, 3).map(Number));
      let bgEl: HTMLElement | null = pre;
      let bgc = [255, 255, 255];
      while (bgEl) {
        const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(bgEl).backgroundColor);
        const p = m ? m[1].split(/[ ,/]+/).map(Number) : [0, 0, 0, 0];
        if (m && (p.length < 4 || p[3] > 0.9)) { bgc = p.slice(0, 3); break; }
        bgEl = bgEl.parentElement;
      }
      const toks: Record<string, number[]> = {};
      pre.querySelectorAll<HTMLElement>('[class*="tok-"]').forEach((e) => {
        toks[e.className] = parse(getComputedStyle(e).color);
      });
      return { bgc, toks };
    });
    expect(Object.keys(rendered.toks).length, 'rendered syntax token kinds').toBeGreaterThan(3);
    for (const [cls, rgb] of Object.entries(rendered.toks)) {
      expect(ratio(rgb as Rgb, rendered.bgc as Rgb), `rendered ${cls} on code block`).toBeGreaterThanOrEqual(3);
    }
    await page.screenshot({ path: join(SHOTS, `${base}-reading.png`) });
    await page.evaluate(() => document.querySelector('.md-reading table')!.scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(SHOTS, `${base}-reading-table.png`) });

    await openNote(page, 'source');
    await page.screenshot({ path: join(SHOTS, `${base}-source.png`) });

    await openNote(page, 'live');
    await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
    await page.waitForSelector('.settings-tab');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `${base}-settings.png`) });
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${base}-palette.png`) });
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.commands.execute('graph:open'));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS, `${base}-graph.png`) });
  });
}

test('legacy built-in themes still apply and keep an explicit accent on top', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  await boot(page);
  await applyTheme(page, 'paper', 'light');
  await openNote(page, 'live');
  const paper = await paintedBg(page, '.cm-content');
  expect(near(paper, hexRgb('#fbf6ec'))).toBe(true);
  // No explicit accent: the theme's own link derivation applies; an explicit accent sets the accent hue.
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'accent', '#d0463c'));
  await page.waitForTimeout(200);
  const accent = (await colors(page, ['--accent']))['--accent'];
  expect(near(accent, hexRgb('#d0463c')) || ratio(accent, hexRgb('#d0463c')) < 1.5).toBe(true);
});

test('theme supplies accent by default and an explicit accent wins', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  await boot(page);
  await applyTheme(page, 'catppuccin', 'dark');
  expect(near((await colors(page, ['--accent']))['--accent'], hexRgb('#cba6f7'))).toBe(true);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'accent', '#2e9d5b'));
  await page.waitForTimeout(200);
  const user = (await colors(page, ['--accent']))['--accent'];
  expect(Math.abs(user[1] - 0x9d) < 40 && user[0] < 100, `explicit accent ${user}`).toBe(true);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'accent', ''));
  await page.waitForTimeout(200);
  expect(near((await colors(page, ['--accent']))['--accent'], hexRgb('#cba6f7'))).toBe(true);
  // The old default value counts as unset, so existing settings files follow themes.
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'accent', '#6c5ce7'));
  await page.waitForTimeout(200);
  expect(near((await colors(page, ['--accent']))['--accent'], hexRgb('#cba6f7'))).toBe(true);
});

test('hover preview of a single-scheme theme flips the scheme and restores it', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  await boot(page);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
  await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
  await page.waitForSelector('[data-theme-key="builtin:github-dark-dimmed"]');
  await expect(page.locator('[data-theme-key="builtin:github"] .cz-swatch-half')).toHaveCount(2);
  await expect(page.locator('[data-theme-key="builtin:github-dark-dimmed"] .cz-swatch-half')).toHaveCount(1);
  await page.locator('[data-theme-key="builtin:flexoki"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'themes-tab.png') });
  await page.hover('[data-theme-key="builtin:github-dark-dimmed"]');
  await expect(page.locator('html')).toHaveClass(/theme-dark/);
  await page.waitForFunction(() => (document.getElementById('tessera-theme')?.textContent ?? '').includes('#212830'));
  await page.mouse.move(5, 5);
  await expect(page.locator('html')).toHaveClass(/theme-light/);
  expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('');
});

test('bundled fonts load lazily, apply, and nothing leaves the app', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  const external: string[] = [];
  const fontFiles: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(ORIGIN) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
    if (/\.woff2(\?|$)/.test(u) && /(inter|fira-code|jetbrains-mono|source-serif-4)-/.test(u)) fontFiles.push(u);
  });
  await boot(page);
  await openNote(page, 'reading');
  expect(fontFiles, 'no bundled font is fetched before one is selected').toEqual([]);
  const fonts: [string, 'interfaceFont' | 'textFont' | 'monoFont', string][] = [
    ['Inter', 'interfaceFont', 'body'],
    ['Source Serif 4', 'textFont', '.md-reading .md-section:not(.is-empty)'],
    ['Fira Code', 'monoFont', '.md-reading pre'],
    ['JetBrains Mono', 'monoFont', '.md-reading pre'],
  ];
  for (const [family, key, sel] of fonts) {
    await page.evaluate(([k, f]) => window.__tessera!.settings.set('appearance', k as 'interfaceFont', f), [key, family]);
    await page.waitForFunction((f) => document.fonts.load(`16px "${f}"`).then(() => document.fonts.check(`16px "${f}"`)), family);
    const used = await page.evaluate((s) => getComputedStyle(document.querySelector(s)!).fontFamily, sel);
    expect(used.replace(/"/g, '').startsWith(family), `${key} -> ${used}`).toBe(true);
    expect(await page.evaluate((f) => document.fonts.check(`16px "${f}"`), family)).toBe(true);
  }
  expect(fontFiles.length, 'font files were fetched from the app origin after selection').toBeGreaterThan(0);
  expect(fontFiles.every((u) => u.startsWith(ORIGIN))).toBe(true);
  // Ligatures toggle: on by default, off removes them from code.
  const lig = () => page.evaluate(() => getComputedStyle(document.querySelector('.md-reading pre')!).fontVariantLigatures);
  expect(await lig()).not.toBe('none');
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'monoLigatures', false));
  await page.waitForTimeout(100);
  expect(await lig()).toBe('none');
  // A theme can supply its own font; the user's explicit font still wins.
  await page.evaluate(() => {
    const st = window.__tessera!.settings;
    st.set('appearance', 'interfaceFont', '');
    st.set('appearance', 'textFont', '');
    st.set('appearance', 'themeName', 'builtin:border');
  });
  await page.waitForFunction(() => (document.getElementById('tessera-theme')?.textContent ?? '').includes('Inter'));
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Inter/);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'interfaceFont', 'Georgia'));
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Georgia/);
  expect(external, 'requests that left the app').toEqual([]);
});
