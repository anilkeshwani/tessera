import { boot, expect, NOTES, reveal, seed, shot, test } from './panes_harness';

test.describe('panes on the mobile layout', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile only');

  test('keeps touch targets at 40px and shows panes', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ideas.md'));

    await reveal(page, 'file-properties');
    await expect(page.locator('.pr-row').first()).toBeVisible({ timeout: 10_000 });
    const remove = await page.locator('.pr-remove').first().boundingBox();
    expect(remove!.height).toBeGreaterThanOrEqual(40);
    await shot(page, 'mobile_properties');

    await reveal(page, 'tags');
    await expect(page.locator('.tg-row').first()).toBeVisible({ timeout: 10_000 });
    const row = await page.locator('.tg-row').first().boundingBox();
    expect(row!.height).toBeGreaterThanOrEqual(40);
    await shot(page, 'mobile_tags');

    await page.evaluate(() => window.__tessera!.workspace.openFile('Atlas.md'));
    await reveal(page, 'backlinks');
    await expect(page.locator('.bl-file-toggle').first()).toBeVisible({ timeout: 10_000 });
    const head = await page.locator('.bl-file-toggle').first().boundingBox();
    expect(head!.height).toBeGreaterThanOrEqual(40);
    await shot(page, 'mobile_backlinks');

    await reveal(page, 'search');
    await page.locator('.sr-input-field').fill('atlas');
    await expect(page.locator('.sr-match').first()).toBeVisible({ timeout: 10_000 });
    const match = await page.locator('.sr-match').first().boundingBox();
    expect(match!.height).toBeGreaterThanOrEqual(40);
    await shot(page, 'mobile_search');
  });
});
