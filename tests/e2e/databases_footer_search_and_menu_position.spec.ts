import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, seedProjects } from './databases_helpers';

const rows = (page: Page) => page.locator('.db-tbody .db-tr:not(.db-group-tr)');

async function setup(page: Page, height = 900): Promise<void> {
  test.skip(test.info().project.name === 'mobile', 'desktop layout');
  await page.setViewportSize({ width: 1440, height });
  await boot(page);
  await seedProjects(page);
  await openFile(page, 'Tracker/Tracker.base');
  await expect(rows(page)).toHaveCount(7, { timeout: 20_000 });
}

const num = (s: string): number => parseFloat(/-?\d+(\.\d+)?/.exec(s.replace(/,/g, ''))?.[0] ?? 'NaN');

test('footer calculations cover only the rows that match the search', async ({ app: page }) => {
  await setup(page);
  const effort = page.locator('.db-calc[aria-label="Calculate effort"]');
  const all = num(await effort.innerText());
  const first = (await rows(page).first().locator('.bs-filename').innerText()).trim();
  await page.locator('.db-tool[aria-label="Search"]').click();
  await page.locator('input[aria-label="Search this database"]').fill(first);
  await expect.poll(() => rows(page).count()).toBeLessThan(7);
  const shown = await rows(page).locator('[data-col="effort"]').allInnerTexts();
  const expected = shown.map(num).filter((n) => !Number.isNaN(n)).reduce((a, b) => a + b, 0);
  await expect.poll(async () => num(await effort.innerText())).toBeCloseTo(expected, 5);
  expect(expected).toBeLessThan(all);
  // Clearing the search restores the full total.
  await page.locator('input[aria-label="Search this database"]').fill('');
  await expect.poll(async () => num(await effort.innerText())).toBeCloseTo(all, 5);
});

test('menus stay inside the window: footer calculation menu and submenus', async ({ app: page }) => {
  await setup(page, 480);
  const inside = async (): Promise<void> => {
    const vp = page.viewportSize()!;
    for (const m of await page.locator('.menu').all()) {
      const b = (await m.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 0.5);
      expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 0.5);
    }
  };
  await page.locator('.db-calc[aria-label="Calculate effort"]').scrollIntoViewIfNeeded();
  await page.locator('.db-calc[aria-label="Calculate effort"]').click();
  await expect(page.locator('.menu')).toHaveCount(1);
  await inside();
  await page.keyboard.press('Escape');
  await expect(page.locator('.menu')).toHaveCount(0);

  // A root menu and its submenus at the bottom right corner.
  for (const at of [{ x: 1430, y: 470 }, { x: 5, y: 470 }, { x: 700, y: 240 }]) {
    await page.evaluate((p) => {
      const sub = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Leaf ${i}`, onClick: () => {} }));
      const items = [
        { label: 'Top', submenu: [{ label: 'Deep', submenu: sub(30) }, ...sub(30)] },
        ...Array.from({ length: 6 }, (_, i) => ({ label: `Item ${i}` })),
      ];
      window.__tessera!.ui.menu(items, p);
    }, at);
    await expect(page.locator('.menu')).toHaveCount(1);
    await inside();
    await page.locator('.menu-item', { hasText: 'Top' }).hover();
    await expect(page.locator('.menu')).toHaveCount(2);
    await inside();
    await page.locator('.menu').nth(1).locator('.menu-item', { hasText: 'Deep' }).hover();
    await expect(page.locator('.menu')).toHaveCount(3);
    await page.waitForTimeout(150);
    await inside();
    await page.keyboard.press('Escape');
    await page.mouse.click(700, 5);
    await expect(page.locator('.menu')).toHaveCount(0);
  }
});
