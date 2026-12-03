import { boot, expect, NOTES, reveal, seed, shot, test } from './panes_harness';

test.describe('tags pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('shows a nested tag tree and searches a tag', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await reveal(page, 'tags');
    await expect(page.locator('.tg-row', { hasText: 'travel' })).toBeVisible({ timeout: 10_000 });
    await page.locator('.tg-row', { hasText: 'travel' }).locator('.tg-chevron').click();
    await expect(page.locator('.tg-row', { hasText: 'europe' })).toBeVisible();
    await shot(page, 'tags_tree');
    await page.locator('.tg-row', { hasText: 'europe' }).click();
    await expect(page.locator('.sr-input-field')).toHaveValue('tag:#travel/europe');
    await expect(page.locator('.sr-file').first()).toBeVisible({ timeout: 10_000 });
  });
});
