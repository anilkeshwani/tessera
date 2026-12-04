import { mkdirSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openMainNote, pickTheme, settle, type Scheme } from './skin_acceptance_support';

/*
 * Property values and names that do not fit their box fade out instead of stopping at the edge,
 * and hovering the row reveals the rest. Fitting values carry no fade. Editing is unchanged.
 */

const SHOTS = process.env.TESSERA_PROPS_SHOTS;
const NOTE = 'Fieldwork/Overflow properties.md';
const LONG_TEXT = 'Observed along the northern ledge at dawn, where ribbon snails gathered in the shade of the glassy basin wall after the tide';
const LONG_URL = 'https://example.org/lantern-shoal/field-notes/tide-pool-survey/2042/ribbon-snail-census?campaign=dawn-survey&site=glass-basin';
const TAGS = ['tide-pool', 'ribbon-snail', 'glass-basin', 'dawn-survey', 'salinity', 'lantern-shoal', 'copper-shelf', 'quiet-ledge'];
const LONG_NAME = 'date of the last full field survey';

const CONTENT = `---
summary: ${LONG_TEXT}
source: ${LONG_URL}
status: observing
${LONG_NAME}: 2042-06-10
salinity: 31
tags: [${TAGS.join(', ')}]
---
# Overflow properties

Body text.
`;

test.skip(({ isMobile }) => !!isMobile, 'The margin column and hover reveal are desktop features');
test.use({ viewport: { width: 1440, height: 900 } });

async function open(page: Page, scheme: Scheme, theme: '' | 'builtin:editorial'): Promise<void> {
  await boot(page, scheme);
  if (theme) await pickTheme(page, theme);
  await page.evaluate(([p, text]) => window.__tessera!.vault.create(p, text), [NOTE, CONTENT] as const);
  await openMainNote(page, 'live', NOTE);
  await expect(page.locator('.lp-properties .pp-row')).toHaveCount(6);
  await settle(page);
  if (!process.env.TESSERA_PROPS_BEFORE) await page.waitForFunction(() => document.querySelector('.lp-properties [data-overflow]'));
}

/** The row whose name input holds `name`. */
async function rowIndex(page: Page, name: string): Promise<number> {
  return page.evaluate((n) => [...document.querySelectorAll<HTMLInputElement>('.lp-properties .pp-name')].findIndex((i) => i.value === n), name);
}
const rowAt = (page: Page, i: number): Locator => page.locator('.lp-properties .pp-row').nth(i);

const mask = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).maskImage);

async function shot(page: Page, label: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const box = await page.locator('.lp-properties').first().boundingBox();
  const pad = 24;
  const clip = box ? { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: Math.min(520, box.height + 2 * pad + 220) } : undefined;
  await page.screenshot({ path: `${SHOTS}/${label}.png`, clip });
  await page.screenshot({ path: `${SHOTS}/${label}-page.png` });
}

for (const scheme of ['light', 'dark'] as Scheme[]) {
  test(`editorial ${scheme}: long values fade, short values do not, hover reveals the rest`, async ({ app: page }) => {
    test.setTimeout(90_000);
    await open(page, scheme, 'builtin:editorial');
    await shot(page, `editorial-${scheme}-rest`);

    const summary = rowAt(page, await rowIndex(page, 'summary'));
    const source = rowAt(page, await rowIndex(page, 'source'));
    const status = rowAt(page, await rowIndex(page, 'status'));
    const long = rowAt(page, await rowIndex(page, LONG_NAME));
    const salinity = rowAt(page, await rowIndex(page, 'salinity'));
    const tags = rowAt(page, await rowIndex(page, 'tags'));

    for (const r of [summary, source]) {
      await expect(r.locator('.pp-text-field')).toHaveAttribute('data-overflow', '');
      expect(await mask(r.locator('input.pp-input'))).toContain('linear-gradient');
    }
    await expect(summary.locator('input.pp-input')).toHaveAttribute('title', LONG_TEXT);
    await expect(long.locator('input.pp-name')).toHaveAttribute('data-overflow', '');
    expect(await mask(long.locator('input.pp-name'))).toContain('linear-gradient');
    await expect(long.locator('input.pp-name')).toHaveAttribute('title', LONG_NAME);
    await expect(tags.locator('.pp-pills')).toHaveAttribute('data-overflow', '');
    expect(await mask(tags.locator('.pp-pills'))).toContain('linear-gradient');

    // Values that fit carry no fade and no tooltip.
    await expect(status.locator('.pp-text-field')).not.toHaveAttribute('data-overflow', '');
    expect(await mask(status.locator('input.pp-input'))).toBe('none');
    await expect(status.locator('input.pp-input')).not.toHaveAttribute('title', /.+/);
    expect(await mask(salinity.locator('input.pp-input'))).toBe('none');

    // Tags show at most two lines until hovered.
    const pills = tags.locator('.pp-pills');
    const lineHeight = await pills.locator('.pp-pill').first().evaluate((el) => el.getBoundingClientRect().height);
    const collapsed = (await pills.boundingBox())!.height;
    expect(collapsed).toBeLessThanOrEqual(lineHeight * 2 + 12);

    // Hover reveals the whole text, wrapped, without moving the first line.
    const input = summary.locator('input.pp-input');
    const restBox = (await input.boundingBox())!;
    const restRow = (await summary.boundingBox())!;
    await summary.hover();
    await expect.poll(async () => (await summary.boundingBox())!.height, { timeout: 3000 }).toBeGreaterThan(restRow.height + 4);
    const peek = summary.locator('.pp-peek-text');
    await expect(peek).toHaveText(LONG_TEXT);
    const peekBox = (await peek.boundingBox())!;
    expect(Math.abs(peekBox.x - restBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(peekBox.y - restBox.y)).toBeLessThanOrEqual(1);
    await shot(page, `editorial-${scheme}-hover-text`);
    // The rows below move up while the first one collapses, so let it finish before aiming at the tags.
    await page.mouse.move(5, 5);
    await expect.poll(async () => (await summary.boundingBox())!.height, { timeout: 3000 }).toBeLessThanOrEqual(restRow.height + 1);
    await tags.hover();
    await expect.poll(async () => (await pills.boundingBox())!.height, { timeout: 3000 }).toBeGreaterThan(collapsed + 4);
    expect(await mask(pills)).toBe('none');
    await shot(page, `editorial-${scheme}-hover-tags`);
    await page.mouse.move(5, 5);
    await expect.poll(async () => (await pills.boundingBox())!.height, { timeout: 3000 }).toBeLessThanOrEqual(collapsed + 1);
  });
}

test('editing a cut-off value shows it without a fade and saves it', async ({ app: page }) => {
  await open(page, 'light', 'builtin:editorial');
  const summary = rowAt(page, await rowIndex(page, 'summary'));
  const input = summary.locator('input.pp-input');
  await input.click();
  expect(await mask(input)).toBe('none');
  await expect(input).toHaveValue(LONG_TEXT);
  await input.fill(`${LONG_TEXT} later`);
  await input.press('Enter');
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.read(p), NOTE)).toContain(`${LONG_TEXT} later`);
  await expect(summary.locator('.pp-text-field')).toHaveAttribute('data-overflow', '');
  expect(await mask(input)).toContain('linear-gradient');
});

test('a tag field with focus shows every tag', async ({ app: page }) => {
  await open(page, 'light', 'builtin:editorial');
  const tags = rowAt(page, await rowIndex(page, 'tags'));
  const pills = tags.locator('.pp-pills');
  const collapsed = (await pills.boundingBox())!.height;
  await page.mouse.move(5, 5);
  await tags.locator('input.pp-pill-input').focus();
  await expect.poll(async () => (await pills.boundingBox())!.height, { timeout: 3000 }).toBeGreaterThan(collapsed + 4);
});

test('default theme: the inline block fades long values too', async ({ app: page }) => {
  await open(page, 'light', '');
  await shot(page, 'default-light-rest');
  const summary = rowAt(page, await rowIndex(page, 'summary'));
  await expect(summary.locator('.pp-text-field')).toHaveAttribute('data-overflow', '');
  expect(await mask(summary.locator('input.pp-input'))).toContain('linear-gradient');
  const status = rowAt(page, await rowIndex(page, 'status'));
  expect(await mask(status.locator('input.pp-input'))).toBe('none');
});

test('editorial: the File properties pane fades long values', async ({ app: page }) => {
  await open(page, 'light', 'builtin:editorial');
  await page.evaluate(() => {
    window.__tessera!.workspace.toggleSidebar('right', true);
    window.__tessera!.workspace.revealPane('file-properties');
  });
  const pane = page.locator('.pr-list');
  await expect(pane).toBeVisible();
  await expect(pane.locator('input.pr-input[data-overflow]').first()).toBeVisible();
  expect(await mask(pane.locator('input.pr-input[data-overflow]').first())).toContain('linear-gradient');
  expect(await mask(pane.locator('input.pr-input:not([data-overflow])').first())).toBe('none');
  await shot(page, 'editorial-light-file-properties');
});
