import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openMainNote, pickTheme, settle, type Scheme } from './skin_acceptance_support';

/*
 * The properties block in a narrow editor: with both sidebars open the editor can be 220 px wide,
 * and the name column used to keep its full width while the values were squeezed to a dot and an x.
 * Each value must keep 80 px, or the row stacks the value under the name, and nothing overflows.
 */

const SHOTS = process.env.TESSERA_PROPS_SHOTS;
const THEMES = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const;
const MIN_VALUE = 80;

test.skip(({ isMobile }) => !!isMobile, 'The sidebars are drawers on mobile, so the editor is never narrow this way');

/** Sizes the window and both sidebars so the editor column is `target` px wide; returns the width reached. */
async function editorWidth(page: Page, target: number): Promise<number> {
  const side = target >= 600 ? 180 : 300;
  await page.setViewportSize({ width: target + 2 * side + 40, height: 600 });
  await page.evaluate((w) => {
    const ws = window.__tessera!.workspace as unknown as { setSidebarWidth(s: 'left' | 'right', w: number): void; toggleSidebar(s: 'left' | 'right', o: boolean): void };
    ws.toggleSidebar('right', true);
    ws.setSidebarWidth('left', w);
    ws.setSidebarWidth('right', w);
  }, side);
  const measure = () => page.locator('.md-view[data-mode="live"] .cm-editor').first().evaluate((el) => el.getBoundingClientRect().width);
  // The splitters and borders take pixels the arithmetic ignores, so correct until the width settles.
  let width = target + 2 * side + 40;
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(250);
    const off = (await measure()) - target;
    if (Math.abs(off) <= 2) break;
    width -= Math.round(off);
    await page.setViewportSize({ width, height: 600 });
  }
  await page.waitForTimeout(250);
  return measure();
}

interface RowReport { name: string; valueWidth: number; stacked: boolean; clipped: boolean }

async function report(page: Page) {
  return page.locator('.lp-properties .pp').first().evaluate((pp) => {
    const rows: RowReport[] = [];
    for (const row of pp.querySelectorAll<HTMLElement>(':scope .pp-row')) {
      const cell = row.querySelector<HTMLElement>('.pp-value-cell');
      const label = row.children[1] as HTMLElement | undefined;
      if (!cell || !label) continue;
      const c = cell.getBoundingClientRect();
      const l = label.getBoundingClientRect();
      const name = row.querySelector<HTMLInputElement>('input.pp-name')?.value ?? label.textContent ?? '';
      const pills = [...cell.querySelectorAll<HTMLElement>('.pp-pill-text')];
      rows.push({
        name,
        valueWidth: c.width,
        stacked: c.top >= l.bottom - 1,
        clipped: pills.some((p) => p.scrollWidth > p.clientWidth + 1 && p.clientWidth < 24),
      });
    }
    const box = pp.getBoundingClientRect();
    return {
      rows,
      overflowX: pp.scrollWidth - pp.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ppWidth: box.width,
      rowHeights: rows.length ? [...pp.querySelectorAll<HTMLElement>(':scope .pp-row')].map((r) => r.getBoundingClientRect().height) : [],
    };
  });
}

for (const theme of THEMES) {
  for (const scheme of ['light', 'dark'] as Scheme[]) {
    const label = theme.replace('builtin:', '') || 'default';
    test(`${label} ${scheme}: property values stay readable in a narrow editor`, async ({ app: page }) => {
      test.setTimeout(120_000);
      await boot(page, scheme);
      if (theme) await pickTheme(page, theme);
      await openMainNote(page, 'live');
      await expect(page.locator('.lp-properties .pp-row')).toHaveCount(5);

      for (const target of [700, 310, 220]) {
        await test.step(`editor ${target}px`, async () => {
          const reached = await editorWidth(page, target);
          expect(Math.abs(reached - target), `editor is about ${target}px wide`).toBeLessThanOrEqual(12);
          await settle(page);
          const r = await report(page);
          expect(r.rows.map((x) => x.name)).toEqual(['tags', 'status', 'site', 'salinity', 'survey']);
          for (const row of r.rows) {
            expect(row.valueWidth >= MIN_VALUE || row.stacked, `${row.name}: value ${Math.round(row.valueWidth)}px wide, stacked ${row.stacked}`).toBe(true);
            expect(row.clipped, `${row.name}: tag text is shrunk to nothing`).toBe(false);
          }
          expect(r.overflowX, 'properties block overflows horizontally').toBeLessThanOrEqual(0);
          expect(r.pageOverflowX, 'page overflows horizontally').toBeLessThanOrEqual(0);
          if (target === 700) {
            // The wide layout keeps the name beside the value on one line.
            expect(r.rows.every((x) => !x.stacked)).toBe(true);
          }
          if (SHOTS) {
            mkdirSync(SHOTS, { recursive: true });
            await page.screenshot({ path: `${SHOTS}/${label}-${scheme}-${target}.png` });
          }
        });
      }
    });
  }
}

test('closing a sidebar that holds focus moves focus to the editor', async ({ app: page }) => {
  await boot(page, 'light');
  await openMainNote(page, 'live');
  await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', true));
  const inRight = page.locator('.ws-sidebar.is-right :is(button, [tabindex="0"], input)').first();
  await inRight.focus();
  expect(await page.evaluate(() => !!document.activeElement?.closest('.ws-sidebar.is-right'))).toBe(true);
  await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', false));
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null)).toBe(true);
});
