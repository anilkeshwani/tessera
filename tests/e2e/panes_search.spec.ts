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

test.describe('search ranking and accents', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  const FILES = {
    'Travel/São Paulo.md': '# São Paulo\n\nNotes from the trip.',
    'Work/Résumé.md': '# Résumé\n\nMy résumé lists the jobs.',
    'Work/Resume plain.md': 'A plain resume without accents.',
    'Notes/Straße.md': 'Die Straße ist lang.',
    'Notes/Other.md': 'Mentions sao paulo once, far down.',
  };

  test('finds accented text without accents and highlights the original characters', async ({ app: page }) => {
    await boot(page);
    await seed(page, FILES);
    await reveal(page, 'search');
    const input = page.locator('.sr-input-field');
    await input.fill('resume');
    await expect(page.locator('.sr-file')).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator('.sr-match mark', { hasText: 'résumé' }).first()).toBeVisible();

    await input.fill('strasse');
    await expect(page.locator('.sr-match mark').first()).toHaveText('Straße', { timeout: 10_000 });

    await input.fill('sao paulo');
    await expect(page.locator('.sr-file').first()).toContainText('São Paulo', { timeout: 10_000 });
    await expect(page.locator('.sr-match mark').first()).toHaveText('São');

    // Match accents turns folding off.
    await input.fill('resume');
    await page.locator('.sr button[aria-label="Match accents"]').click();
    await expect(page.locator('.sr-file')).toHaveCount(1, { timeout: 10_000 });
    await page.locator('.sr button[aria-label="Match accents"]').click();
    await expect(page.locator('.sr-file')).toHaveCount(2, { timeout: 10_000 });

    // Opening a folded match selects the accented characters in the note.
    await page.locator('.sr-match', { hasText: 'My résumé' }).click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getSelection())).toBe('résumé');
  });

  test('offers relevance as the default sort with the others selectable', async ({ app: page }) => {
    await boot(page);
    await seed(page, FILES);
    await reveal(page, 'search');
    await page.locator('.sr-input-field').fill('paulo');
    await expect(page.locator('.sr-file')).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator('.sr-file').first()).toContainText('São Paulo');
    await page.locator('.sr button[aria-label="Sort order"]').click();
    await expect(page.locator('.menu-item', { hasText: 'Relevance' })).toBeVisible();
    await page.locator('.menu-item', { hasText: 'File name (Z to A)' }).click();
    await expect(page.locator('.sr-file').first()).toContainText('São Paulo');
    await expect(page.locator('.sr-file').nth(1)).toContainText('Other');
  });

  test('the quick switcher ignores accents and highlights the accented name', async ({ app: page }) => {
    await boot(page);
    await seed(page, FILES);
    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    const input = page.locator('.suggest-input');
    await input.fill('sao paulo');
    await expect(page.locator('.suggest-item').first()).toContainText('São Paulo');
    await expect(page.locator('.suggest-item').first().locator('mark').first()).toHaveText('São');
    await input.fill('strasse');
    await expect(page.locator('.suggest-item').first()).toContainText('Straße');
  });
});
