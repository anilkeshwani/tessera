import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';

test('ordinary search reports skipped notes and clears the count for literal searches', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Skipped survey.md', `otter ${'a'.repeat(2048)}`);
    await app.vault.create('Healthy survey.md', 'An otter crossed the invented pool.');
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
    app.commands.execute('global-search:open');
  });
  const query = page.getByRole('textbox', { name: 'Search query' });
  await query.fill('/otter/');
  const skipped = page.getByTestId('search-regex-skipped');
  await expect(skipped).toContainText('left out 1 note');
  await expect(page.locator('.sr-file')).toContainText('Healthy survey');
  await skipped.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(skipped.getByRole('listitem')).toContainText('Skipped survey.md');
  await query.fill('otter');
  await expect(skipped).toHaveCount(0);
  await expect(page.locator('.sr-file')).toHaveCount(2);
});
