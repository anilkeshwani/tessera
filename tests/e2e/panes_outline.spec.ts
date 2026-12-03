import { boot, expect, NOTES, reveal, seed, shot, test } from './panes_harness';

test.describe('outline pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('shows the outline and jumps to a heading', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Atlas.md'));
    await reveal(page, 'outline');
    await expect(page.locator('.ou-row')).toHaveCount(3, { timeout: 10_000 });
    await shot(page, 'outline');
    await page.locator('.ou-row', { hasText: 'Cities' }).click();
    await page.locator('.ou-chevron').first().click();
    await expect(page.locator('.ou-row')).toHaveCount(1);
    await shot(page, 'outline_collapsed');
  });
});
