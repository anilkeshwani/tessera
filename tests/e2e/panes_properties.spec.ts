import { boot, expect, NOTES, reveal, seed, setTheme, shot, test } from './panes_harness';

test.describe('properties panes', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('edits file properties and lists all properties', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Ideas.md'));
    await reveal(page, 'file-properties');
    await expect(page.locator('.pr-row')).toHaveCount(4, { timeout: 10_000 });
    await shot(page, 'properties_file');
    const rating = page.getByLabel('rating', { exact: true });
    await rating.fill('5');
    await rating.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.read('Ideas.md'))).toContain('rating: 5');
    await reveal(page, 'all-properties');
    await expect(page.locator('.pr-all-row', { hasText: 'rating' })).toBeVisible();
    await shot(page, 'properties_all');
  });
});
