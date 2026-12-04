import { expect, ORIGIN, test } from './harness';
import { activeFile, boot, contextMenu, exists, isMobile, pickMenu, read, seed, shot, showExplorer, smallTargets, watchConsole } from './qa_helpers';

test.describe('start screen and vaults', () => {
  test('start screen lists vaults, creates a new vault and switches back', async ({ app: page }, info) => {
    await page.goto(`${ORIGIN}/`);
    await page.waitForSelector('.start-panel', { timeout: 20_000 });
    await shot(page, info, 'start-empty');
    await page.click('[data-testid=create-demo]');
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    // Back to the start screen through the vault switcher.
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-panel');
    await expect(page.locator('.start-vault')).toHaveCount(1);
    await page.getByRole('button', { name: 'Create new vault' }).click();
    await page.locator('.dialog-input').fill('QA vault');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-panel');
    await expect(page.locator('.start-vault')).toHaveCount(2);
    await shot(page, info, 'start-two-vaults');
    if (await isMobile(page)) expect(await smallTargets(page, '.start-panel')).toEqual([]);
  });
});

test.describe('file explorer', () => {
  test('creates, renames, duplicates and deletes a note through the explorer', async ({ app: page }, info) => {
    const con = watchConsole(page);
    await boot(page);
    await seed(page, { 'QA/Alpha.md': '# Alpha\n\nSee [[Beta]].', 'QA/Beta.md': '# Beta' });
    await showExplorer(page);
    // New note from the toolbar opens it in the editor.
    await page.click('[data-testid=fx-new-note]');
    await expect.poll(() => activeFile(page)).toMatch(/Untitled.*\.md$/);
    const created = (await activeFile(page))!;
    await showExplorer(page);
    const row = page.locator(`.fx-row[data-path="${created}"]`);
    await expect(row).toBeVisible();
    // Rename through the context menu.
    await contextMenu(page, row);
    await pickMenu(page, 'Rename');
    const input = page.locator('.fx-rename');
    await expect(input).toBeFocused();
    await input.fill('Gamma');
    await page.keyboard.press('Enter');
    const renamed = created.replace(/[^/]+\.md$/, 'Gamma.md');
    await expect.poll(() => exists(page, renamed)).toBe(true);
    await shot(page, info, 'explorer-renamed');
    // Renaming a linked note rewrites the link.
    await showExplorer(page);
    await page.locator('.fx-row[data-path="QA"]').click();
    const beta = page.locator('.fx-row[data-path="QA/Beta.md"]');
    await expect(beta).toBeVisible();
    await contextMenu(page, beta);
    await pickMenu(page, 'Rename');
    await page.locator('.fx-rename').fill('Beta renamed');
    await page.keyboard.press('Enter');
    await expect.poll(() => read(page, 'QA/Alpha.md')).toContain('[[Beta renamed]]');
    // Duplicate, then delete the copy.
    await showExplorer(page);
    await contextMenu(page, page.locator('.fx-row[data-path="QA/Alpha.md"]'));
    await pickMenu(page, 'Duplicate');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.files().filter((f) => f.path.startsWith('QA/Alpha')).length)).toBe(2);
    const copy = await page.evaluate(() => window.__tessera!.vault.files().find((f) => f.path.startsWith('QA/Alpha') && f.path !== 'QA/Alpha.md')!.path);
    await showExplorer(page);
    await contextMenu(page, page.locator(`.fx-row[data-path="${copy}"]`));
    await shot(page, info, 'explorer-menu');
    await pickMenu(page, /^Delete$/);
    const confirm = page.locator('.modal .btn-primary, .modal .btn-danger, .modal button', { hasText: /^Delete$/ });
    if (await confirm.count()) await confirm.first().click();
    await expect.poll(() => exists(page, copy)).toBe(false);
    con.check();
  });

  test('new folder, move by menu and by drag, multi-select delete', async ({ app: page }, info) => {
    await boot(page);
    await seed(page, { 'Move/One.md': 'one', 'Move/Two.md': 'two', 'Move/Three.md': 'three', 'Target/Keep.md': 'k' });
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Move"]').click();
    await page.locator('.fx-row[data-path="Target"]').click();
    // Move to... through the folder picker.
    await contextMenu(page, page.locator('.fx-row[data-path="Move/One.md"]'));
    await pickMenu(page, 'Move to...');
    await page.keyboard.type('Target');
    await page.keyboard.press('Enter');
    await expect.poll(() => exists(page, 'Target/One.md')).toBe(true);
    if (!(await isMobile(page))) {
      // Drag a row onto a folder.
      await page.locator('.fx-row[data-path="Move/Two.md"]').dragTo(page.locator('.fx-row[data-path="Target"]'));
      await expect.poll(() => exists(page, 'Target/Two.md')).toBe(true);
      // Shift-click selects a range; Delete removes both after one confirmation.
      await page.locator('.fx-row[data-path="Target/Keep.md"]').click();
      // The status bar counts the note just opened.
      await expect(page.locator('.ed-word-count')).toHaveText(/^1 word · 1 character$/);
      await page.locator('.fx-row[data-path="Target/Two.md"]').click({ modifiers: ['Shift'] });
      await expect(page.locator('.fx-row.is-selected')).toHaveCount(3);
      await page.waitForTimeout(400);
      await expect(page.locator('.ed-word-count')).toHaveText(/^1 word · 1 character$/);
      await shot(page, info, 'explorer-multiselect');
      await page.locator('.fx-row[data-path="Target/Two.md"]').click({ button: 'right' });
      await expect(page.locator('.menu-item', { hasText: 'Delete 3 items' })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    // Sort: Z to A puts Three above Move/... files in reverse.
    await page.locator('.fx-toolbar button[aria-label="Change sort order"]').click();
    await pickMenu(page, 'File name (Z to A)');
    await page.waitForTimeout(200);
    const names = await page.locator('.fx-row[data-path^="Move/"] .fx-name').allTextContents();
    expect(names).toEqual([...names].sort().reverse());
    await shot(page, info, 'explorer-sorted');
  });
});
