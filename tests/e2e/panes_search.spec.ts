import { boot, expect, NOTES, reveal, seed, setTheme, shot, test } from './panes_harness';

test.describe('search pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('searches, shows grouped results and opens a match', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await reveal(page, 'search');
    const input = page.locator('.sr-input-field');
    await expect(input).toBeVisible();
    await shot(page, 'search_empty');

    await input.fill('atlas');
    await expect(page.locator('.sr-file').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.sr-summary')).toContainText('files');
    await expect(page.locator('.sr-match mark').first()).toBeVisible();
    await shot(page, 'search_results');

    await input.fill('tag:#travel path:(');
    await expect(page.locator('.sr-error')).toBeVisible();
    await shot(page, 'search_error');

    await input.fill('ta');
    await expect(page.locator('.sr-pop-item', { hasText: 'tag:' })).toBeVisible();
    await shot(page, 'search_hints');

    await input.fill('atlas');
    await expect(page.locator('.sr-match mark').first()).toHaveText(/atlas/i, { timeout: 10_000 });
    await page.locator('.sr-match').first().click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).not.toBeNull();

    await page.locator('.sr button[aria-label="Show more context"]').click();
    await expect(page.locator('.sr-ctx-line').first()).toBeVisible();
    await shot(page, 'search_context');
    await setTheme(page, 'dark');
    await shot(page, 'search_context_dark');
  });
});
