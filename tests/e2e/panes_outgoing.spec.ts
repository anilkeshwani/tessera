import { boot, expect, NOTES, reveal, seed, setTheme, shot, test } from './panes_harness';

test.describe('outgoing links pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('lists outgoing links and unresolved links', async ({ app: page }) => {
    await boot(page);
    await seed(page, { ...NOTES, 'Broken.md': 'Links to [[Paris]] and [[Nowhere land]]. Also mentions Ideas in text.' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Broken.md'));
    await reveal(page, 'outgoing-links');
    await expect(page.locator('.og-row').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.og-row.is-unresolved')).toContainText('Nowhere land');
    await expect(page.locator('.bl-unlinked').first()).toBeVisible({ timeout: 10_000 });
    await shot(page, 'outgoing');
  });
});
