import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, ORIGIN, test } from './harness';
import { FIELD_GUIDE, LINKED, SHOWCASE } from './fixtures/wp2/showcase_notes';

// Live preview and reading view must agree: same type scale, title, properties and spacing.
// Screenshots for visual review go to $TMPDIR/wp2-shots/parity (outside test-results, which runs clear).
const SHOTS = join(process.env.TMPDIR ?? tmpdir(), 'wp2-shots', 'parity');

const THEMES: { id: string; scheme: 'light' | 'dark'; theme: string }[] = [
  { id: 'default-light', scheme: 'light', theme: '' },
  { id: 'default-dark', scheme: 'dark', theme: '' },
  { id: 'flexoki-light', scheme: 'light', theme: 'builtin:flexoki' },
  { id: 'github-dark', scheme: 'dark', theme: 'builtin:github' },
  { id: 'catppuccin-dark', scheme: 'dark', theme: 'builtin:catppuccin' },
  { id: 'border-light', scheme: 'light', theme: 'builtin:border' },
];

async function boot(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async ([guide, show, linked]) => {
    const t = window.__tessera!;
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const g = canvas.getContext('2d')!;
    const sky = g.createLinearGradient(0, 0, 0, 540);
    sky.addColorStop(0, '#f6c28b');
    sky.addColorStop(0.55, '#c86f6f');
    sky.addColorStop(0.56, '#2f5d73');
    sky.addColorStop(1, '#16323f');
    g.fillStyle = sky;
    g.fillRect(0, 0, 960, 540);
    g.fillStyle = '#fbe3b3';
    g.beginPath();
    g.arc(620, 290, 46, 0, Math.PI * 2);
    g.fill();
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    await t.vault.create('wp2/shoreline.png', new Uint8Array(await blob.arrayBuffer()));
    await t.vault.create('wp2/Field guide.md', guide);
    await t.vault.create('wp2/Showcase.md', show);
    await t.vault.create('wp2/Linked note.md', linked);
  }, [FIELD_GUIDE, SHOWCASE, LINKED]);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function setTheme(page: Page, scheme: string, theme: string): Promise<void> {
  await page.evaluate(([s, n]) => {
    window.__tessera!.settings.set('appearance', 'theme', s as 'dark');
    window.__tessera!.settings.set('appearance', 'themeName', n);
  }, [scheme, theme]);
  await page.waitForTimeout(300);
}

async function open(page: Page, path: string, mode: 'live' | 'reading'): Promise<void> {
  await page.evaluate(([p, m]) => window.__tessera!.workspace.openFile(p, { state: { mode: m as 'live' } }), [path, mode]);
  const sel = mode === 'reading' ? '.md-view[data-mode="reading"] .md-reading .md-section:not(.is-empty)' : '.md-view[data-mode="live"] .cm-content .cm-line';
  await page.waitForSelector(sel);
  await page.waitForTimeout(500);
}

/** Computed font size in px of the first element matching each selector, inside the active view. */
async function sizes(page: Page, selectors: Record<string, string>): Promise<Record<string, number>> {
  // The editor only renders lines near the viewport, so scroll through the note collecting sizes.
  return page.evaluate(async (sels) => {
    const out: Record<string, number> = {};
    const view = [...document.querySelectorAll<HTMLElement>('.md-view')].find((v) => v.offsetParent !== null)!;
    const scroller = view.querySelector<HTMLElement>(view.dataset.mode === 'reading' ? '.md-reading-scroll' : '.cm-scroller')!;
    for (let top = 0; top < scroller.scrollHeight; top += 400) {
      scroller.scrollTop = top;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (const [k, s] of Object.entries(sels)) {
        if (out[k] !== undefined) continue;
        const el = view.querySelector(s);
        if (el) out[k] = parseFloat(getComputedStyle(el).fontSize);
      }
    }
    scroller.scrollTop = 0;
    for (const k of Object.keys(sels)) out[k] ??= -1;
    return out;
  }, selectors);
}

test('live preview and reading view share the type scale', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  test.setTimeout(90_000);
  await boot(page);
  await open(page, 'wp2/Field guide.md', 'live');
  const live = await sizes(page, {
    title: '.lp-inline-title', h2: '.cmt-h2', h3: '.cmt-h3', h4: '.cmt-h4', h5: '.cmt-h5', h6: '.cmt-h6',
    code: '.lp-code-line:not(.lp-code-fence)', inlineCode: '.lp-code', footnote: '.lp-footnote-ref', tag: '.lp-tag', body: '.cm-content',
  });
  await open(page, 'wp2/Field guide.md', 'reading');
  const read = await sizes(page, {
    title: '.md-reading-title', h2: '.md-rendered h2', h3: '.md-rendered h3', h4: '.md-rendered h4', h5: '.md-rendered h5', h6: '.md-rendered h6',
    code: '.md-code-pre', inlineCode: 'p > code', footnote: '.md-footnote-ref', tag: 'a.tag', body: '.md-rendered',
  });
  expect(read).toEqual(live);
  expect(live.title).toBeCloseTo(live.body * 1.75, 1);

  // One properties widget style in both views.
  await expect(page.locator('.md-reading-properties .pp.pp-readonly')).toBeVisible();
  await expect(page.locator('.md-reading .md-properties')).toHaveCount(0);
  // Footnote references carry no brackets.
  const ref = await page.locator('.md-footnote-ref a').first().evaluate((a) => getComputedStyle(a, '::before').content);
  expect(ref === 'none' || ref === 'normal').toBe(true);

  // The inline title hides when the first heading repeats the file name.
  await open(page, 'wp2/Showcase.md', 'reading');
  await expect(page.locator('.md-reading-title')).toHaveCount(0);
  await open(page, 'wp2/Showcase.md', 'live');
  await expect(page.locator('.cm-content .lp-inline-title')).toHaveCount(0);
  await expect(page.locator('.cm-content .cmt-h1').first()).toHaveText('Showcase');
  // Opening a note puts the caret after its leading heading, so the heading shows rendered.
  await expect(page.locator('.cm-content .lp-h1')).not.toContainText('#');
});

test('screenshots of both views in six themes', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  await boot(page);
  await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', false));
  for (const t of THEMES) {
    await setTheme(page, t.scheme, t.theme);
    for (const mode of ['live', 'reading'] as const) {
      await open(page, 'wp2/Field guide.md', mode);
      const scroller = mode === 'reading' ? '.md-view[data-mode="reading"] .md-reading-scroll' : '.md-view[data-mode="live"] .cm-scroller';
      const full = t.id === 'default-light' || t.id === 'default-dark';
      const stops = full ? [0, 780, 1560, 2340, 3120, 3900] : [0, 1560];
      for (const [i, y] of stops.entries()) {
        await page.locator(scroller).evaluate((el, top) => (el.scrollTop = top), y);
        await page.waitForTimeout(350);
        await page.locator('.ws-root').screenshot({ path: join(SHOTS, `${t.id}-${mode}-${i}.png`) });
      }
    }
  }
});
