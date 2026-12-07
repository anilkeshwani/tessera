import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Editor layout options of skins (margin notes, recede, rulers): each is turned on with the default
// theme, its structure checked, then turned off and the DOM checked against today's.
// Screenshots go to SKIN_SHOTS_DIR (default $TMPDIR/skin-editor-shots).
const SHOTS = process.env.SKIN_SHOTS_DIR ?? join(process.env.TMPDIR ?? '/tmp', 'skin-editor-shots');
mkdirSync(SHOTS, { recursive: true });

test.use({ viewport: { width: 1600, height: 1000 } });
// Margin column, rulers and the fading chrome are desktop layouts.
test.beforeEach(({}, info) => test.skip(info.project.name === 'mobile', 'desktop layout'));

const NOTE = `---
created: 2026-11-19
site: Harrow Point, north cove
stations: 42
status: drafting
---
# Lichen transects

We returned to the forty-two stations on the morning of the 17th, two days after the last of the gales. When a thallus loses its outer rim to abrasion, does it regrow from the damaged edge or start again from the center?[^cal] Last year's figures assume steady radial growth.

The answer matters for dating. If loss resets the clock, every storm-damaged rosette on the south face reads younger than the rock it sits on.[^south] A second reference to the same note[^cal] adds no second note.

## Method

Each station is a 20 by 20 cm quadrat marked with two stainless pins.^[Pins were replaced at stations 4 and 9.] We photograph it square-on and trace every rosette wider than 4 mm.

## Measurements

${Array.from({ length: 30 }, (_, i) => `Row ${i + 1} of the measurement log, recorded by hand on the day sheets.`).join('\n\n')}

### Fit

The fit uses the stations that kept their pins.

[^cal]: Calipers were zeroed against the brass reference block each morning; drift never passed 0.02 mm.
[^south]: Stations 31 to 36 are left out of the south face mean.
`;

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('Lichen transects.md', n);
    window.__tessera!.workspace.toggleSidebar('right', false);
  }, NOTE);
}

async function openNote(page: Page, mode: 'live' | 'reading'): Promise<void> {
  await page.evaluate((m) => window.__tessera!.workspace.openFile('Lichen transects.md', { state: { mode: m } }), mode);
  await page.waitForSelector(mode === 'reading' ? '.md-view[data-mode="reading"] .md-reading .md-section:not(.is-empty)' : '.md-view[data-mode="live"] .cm-content');
  await page.waitForTimeout(500);
}

const OFF = { margin: 'off', recede: 'off', rulers: 'off' };

/** Store setters merge objects, so every option of this spec is written each time. */
async function setLayout(page: Page, layout: Record<string, string>): Promise<void> {
  await page.evaluate((l) => window.__tessera!.settings.set('appearance', 'layout', l as never), { ...OFF, ...layout });
  await page.waitForTimeout(400);
}

async function setScheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
  await page.waitForTimeout(300);
}

/** The editor DOM that a layout option could touch, for comparing off with today's. */
async function editorShape(page: Page) {
  return page.evaluate(() => {
    const q = (s: string) => document.querySelectorAll(s).length;
    const props = document.querySelector<HTMLElement>('.md-view .lp-properties, .md-view .md-reading-properties');
    const content = document.querySelector<HTMLElement>('.md-view .cm-content');
    return {
      skinEls: q('.md-view [class*="skin-"]'),
      wide: q('[data-margin-wide]'),
      receded: document.documentElement.classList.contains('skin-receded'),
      propsPosition: props ? getComputedStyle(props).position : null,
      contentBox: content ? [content.getBoundingClientRect().left, content.getBoundingClientRect().width] : null,
      scrollerPad: getComputedStyle(document.querySelector('.md-view .cm-scroller') ?? document.body).paddingRight,
      editorPad: getComputedStyle(document.querySelector('.md-view .cm-editor') ?? document.body).paddingRight,
    };
  });
}

test('margin notes: footnotes and properties in the margin, inline when narrow, gone when off', async ({ app: page }) => {
  await boot(page);
  await openNote(page, 'live');
  const before = await editorShape(page);
  expect(before.skinEls).toBe(0);

  await setLayout(page, { margin: 'notes' });
  await expect(page.locator('.md-view[data-margin-wide]')).toHaveCount(1);
  const notes = page.locator('.cm-scroller .skin-margin-note');
  await expect(notes).toHaveCount(3);
  await expect(notes.first()).toContainText('Calipers were zeroed');

  const geo = await page.evaluate(() => {
    const line = document.querySelector('.cm-content .cm-line')!.getBoundingClientRect();
    const props = document.querySelector('.lp-properties')!.getBoundingClientRect();
    const ns = [...document.querySelectorAll('.cm-scroller .skin-margin-note')].map((n) => n.getBoundingClientRect());
    return { textRight: line.right, props: { left: props.left, bottom: props.bottom }, notes: ns.map((r) => ({ left: r.left, top: r.top, bottom: r.bottom })) };
  });
  expect(geo.props.left).toBeGreaterThan(geo.textRight);
  for (const n of geo.notes) expect(n.left).toBeGreaterThan(geo.textRight);
  const sorted = [...geo.notes].sort((a, b) => a.top - b.top);
  expect(sorted[0].top).toBeGreaterThanOrEqual(geo.props.bottom);
  for (let i = 1; i < sorted.length; i++) expect(sorted[i].top).toBeGreaterThanOrEqual(sorted[i - 1].bottom);

  // The properties stay the editable component.
  await expect(page.locator('.lp-properties > .pp')).toHaveCount(1);

  await page.screenshot({ path: join(SHOTS, 'margin-live-light.png') });
  await setScheme(page, 'dark');
  await page.screenshot({ path: join(SHOTS, 'margin-live-dark.png') });
  await setScheme(page, 'light');

  // Clicking a note puts the caret in its definition.
  await notes.first().click();
  const line = await page.evaluate(() => {
    const ed = window.__tessera!.workspace.activeEditor()!;
    return ed.getLine(ed.getCursor().line);
  });
  expect(line.startsWith('[^cal]:')).toBe(true);

  // An editor created while the option is on gets the column too.
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
  await openNote(page, 'live');
  await expect(page.locator('.cm-scroller .skin-margin-note')).toHaveCount(3);

  // Reading view: notes beside their references, the list at the end hidden.
  await openNote(page, 'reading');
  await expect(page.locator('.md-reading .skin-margin-note')).toHaveCount(3);
  await expect(page.locator('.md-rendered .md-footnotes')).toBeHidden();
  await expect(page.locator('.md-reading-properties')).toHaveCSS('position', 'absolute');
  await page.screenshot({ path: join(SHOTS, 'margin-reading-light.png') });
  await setScheme(page, 'dark');
  await page.screenshot({ path: join(SHOTS, 'margin-reading-dark.png') });
  await setScheme(page, 'light');

  // A narrow pane keeps today's inline layout.
  await page.setViewportSize({ width: 1000, height: 1000 });
  await expect(page.locator('.md-view[data-margin-wide]')).toHaveCount(0);
  await expect(page.locator('.md-reading .skin-margin-col')).toBeHidden();
  await expect(page.locator('.md-rendered .md-footnotes')).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1000 });

  await openNote(page, 'live');
  await setLayout(page, {});
  expect(await editorShape(page)).toEqual(before);
});

test('recede: the chrome fades after a second of typing and returns on pointer movement', async ({ app: page }) => {
  await boot(page);
  await openNote(page, 'live');
  const before = await editorShape(page);
  const type = async (ms: number) => {
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    const end = Date.now() + ms;
    while (Date.now() < end) await page.keyboard.type('a', { delay: 60 });
  };

  await setLayout(page, { recede: 'on' });
  await type(1500);
  await expect(page.locator('html.skin-receded')).toHaveCount(1);
  await page.waitForTimeout(800);
  expect(await page.locator('.ws-status').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect(await page.locator('.ws-tab.is-active').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await page.screenshot({ path: join(SHOTS, 'recede-light.png') });
  await page.mouse.move(400, 400);
  await page.mouse.move(420, 420);
  await expect(page.locator('html.skin-receded')).toHaveCount(0);

  // Escape also brings it back.
  await type(1500);
  await expect(page.locator('html.skin-receded')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('html.skin-receded')).toHaveCount(0);

  // A short burst does not fade anything.
  await type(400);
  await page.waitForTimeout(1200);
  await expect(page.locator('html.skin-receded')).toHaveCount(0);

  await setLayout(page, {});
  await type(1500);
  await expect(page.locator('html.skin-receded')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.undo());
  const after = await editorShape(page);
  expect(after).toEqual(before);
});

test('rulers: character scale and heading ruler, clicking a tick scrolls to the heading', async ({ app: page }) => {
  await boot(page);
  await openNote(page, 'live');
  const before = await editorShape(page);

  await setLayout(page, { rulers: 'on' });
  await expect(page.locator('.skin-col-scale')).toBeVisible();
  const ticks = page.locator('.skin-heading-ruler .skin-heading-tick');
  await expect(ticks).toHaveCount(4);
  expect(await ticks.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.level))).toEqual(['1', '2', '2', '3']);
  // Ticks run down the ruler in document order.
  const ys = await ticks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);

  // The caret mark sits at the caret's column.
  await page.evaluate(() => {
    const ed = window.__tessera!.workspace.activeEditor()!;
    const n = [...Array(ed.lineCount()).keys()].find((i) => ed.getLine(i).startsWith('Each station'))!;
    ed.focus();
    ed.setCursor({ line: n, ch: 30 });
  });
  await page.waitForTimeout(300);
  const mark = await page.evaluate(() => {
    const m = document.querySelector('.skin-col-scale-mark')!.getBoundingClientRect();
    const c = document.querySelector('.cm-cursor')?.getBoundingClientRect();
    const sc = document.querySelector('.skin-col-scale')!.getBoundingClientRect();
    return { mark: m.left, caret: c?.left ?? null, hidden: (document.querySelector('.skin-col-scale-mark') as HTMLElement).hidden, scale: [sc.left, sc.width, sc.top], tf: (document.querySelector('.skin-col-scale') as HTMLElement).style.transform, mtf: (document.querySelector('.skin-col-scale-mark') as HTMLElement).style.transform };
  });
  expect(mark.hidden).toBe(false);
  expect(Math.abs(mark.mark - mark.caret!)).toBeLessThan(4);

  await page.screenshot({ path: join(SHOTS, 'rulers-light.png') });
  await setScheme(page, 'dark');
  await page.screenshot({ path: join(SHOTS, 'rulers-dark.png') });
  await setScheme(page, 'light');

  await ticks.nth(2).click();
  await page.waitForTimeout(300);
  const headTop = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.cm-line')].find((l) => l.textContent?.trim().replace(/^#+\s*/, '') === 'Measurements');
    return el ? el.getBoundingClientRect().top - document.querySelector('.cm-scroller')!.getBoundingClientRect().top : null;
  });
  expect(headTop).not.toBeNull();
  expect(headTop!).toBeGreaterThanOrEqual(0);
  expect(headTop!).toBeLessThan(120);
  // The tick also puts the caret on the heading, so its line shows the markup.
  expect(await page.evaluate(() => { const ed = window.__tessera!.workspace.activeEditor()!; return ed.getLine(ed.getCursor().line); })).toBe('## Measurements');

  await page.locator('.cm-scroller').evaluate((el) => (el.scrollTop = 0));
  await setLayout(page, {});
  await page.waitForTimeout(200);
  const after = await editorShape(page);
  expect(after).toEqual(before);
});
