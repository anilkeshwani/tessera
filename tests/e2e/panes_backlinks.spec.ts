import { boot, expect, NOTES, reveal, seed, setTheme, shot, test } from './panes_harness';

test.describe('backlinks pane', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('shows backlinks and links an unlinked mention', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Atlas.md'));
    await reveal(page, 'backlinks');
    await expect(page.locator('.ps-section-title', { hasText: /^linked mentions/i })).toBeVisible();
    await expect(page.locator('.bl-file').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.bl-hit').first()).toBeVisible();
    await expect(page.locator('.bl-status')).toContainText('linked note');
    await shot(page, 'backlinks_linked');

    await page.locator('.ps-section-toggle', { hasText: /unlinked mentions/i }).click();
    await expect(page.locator('.bl-unlinked').first()).toBeVisible({ timeout: 15_000 });
    await shot(page, 'backlinks_unlinked');
    await page.locator('.bl-link-btn').first().click();
    await expect.poll(async () => page.evaluate(async () => {
      const a = window.__tessera!;
      return (await a.vault.read('Paris.md')) + (await a.vault.read('Journal/2024-01-05.md'));
    }), { timeout: 15_000 }).toMatch(/\[\[Atlas(\|atlas)?\]\]/);
    await setTheme(page, 'dark');
    await shot(page, 'backlinks_dark');
  });
});
