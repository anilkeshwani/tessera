import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';

test('keeps command hotkeys in the cheat sheet when switching platforms', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(() => {
    const app = window.__tessera!;
    app.commands.register({ id: 'synthetic:next', name: 'Synthetic next change', hotkeys: [{ key: 'F7', modifiers: [] }] });
    app.commands.register({ id: 'synthetic:previous', name: 'Synthetic previous change', hotkeys: [{ key: 'F7', modifiers: ['Shift'] }] });
    app.commands.execute('app:print-keyboard-cheat-sheet');
  });
  for (const platform of ['Windows and Linux', 'macOS']) {
    await page.getByRole('button', { name: platform, exact: true }).click();
    await expect(page.locator('.kb-cheat-item').filter({ hasText: 'Synthetic next change' })).toContainText('F7');
    await expect(page.locator('.kb-cheat-item').filter({ hasText: 'Synthetic previous change' })).toContainText(/(?:⇧|Shift).*F7/);
  }
});
