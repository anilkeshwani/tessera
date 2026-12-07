import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';

test('linktype: finds notes by the type of their links', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Lt claim.md', 'supports:: [[Lt evidence]]\nsome text');
    await app.vault.create('Lt evidence.md', 'Evidence body');
    await app.vault.create('Lt rebuttal.md', 'refutes:: [[Lt claim]]');
    await app.vault.create('Lt plain.md', 'just [[Lt evidence]]');
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
    app.commands.execute('global-search:open');
  });
  const query = page.getByRole('textbox', { name: 'Search query' });
  await query.fill('linkt');
  await expect(page.getByText('Notes with links of a type, or * for any')).toBeVisible();
  await query.fill('linktype:supports');
  await expect(page.locator('.sr-file')).toHaveCount(1);
  await expect(page.locator('.sr-file')).toContainText('Lt claim');
  await query.fill('linktype:* path:Lt');
  await expect(page.locator('.sr-file')).toHaveCount(2);
  await query.fill('linktype:refutes:[[lt claim]]');
  await expect(page.locator('.sr-file')).toHaveCount(1);
  await expect(page.locator('.sr-file')).toContainText('Lt rebuttal');
  await query.fill('backlinktype:supports');
  await expect(page.locator('.sr-file')).toHaveCount(1);
  await expect(page.locator('.sr-file')).toContainText('Lt evidence');
  await query.fill('path:Lt -linktype:*');
  await expect(page.locator('.sr-file')).toHaveCount(2);
});
