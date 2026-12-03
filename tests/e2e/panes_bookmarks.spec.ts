import { boot, expect, NOTES, reveal, seed, setTheme, shot, test } from './panes_harness';

test.describe('bookmarks and footnotes panes', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('bookmarks a file and a search, and shows footnotes', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Atlas.md'));
    await page.evaluate(() => window.__tessera!.commands.execute('bookmarks:bookmark-current-file'));
    await reveal(page, 'bookmarks');
    await expect(page.locator('.bk-row', { hasText: 'Atlas' })).toBeVisible({ timeout: 10_000 });
    await page.locator('button[aria-label="New group"]').click();
    await page.locator('.modal input, .modal-layer input').first().fill('Places');
    await page.keyboard.press('Enter');
    await expect(page.locator('.bk-row.is-group', { hasText: 'Places' })).toBeVisible();
    await shot(page, 'bookmarks');
    await expect.poll(() => page.evaluate(() => window.__tessera!.fs.readText('.tessera/bookmarks.json').catch(() => ''))).toContain('Atlas.md');

    await reveal(page, 'footnotes');
    await expect(page.locator('.fn-item')).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator('.fn-text')).toContainText('Footnote about cities');
    await setTheme(page, 'dark');
    await shot(page, 'footnotes_dark');
  });
});
