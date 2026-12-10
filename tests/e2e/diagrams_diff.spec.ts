import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, seed, test } from './panes_harness';

const fixture = (name: string) => readFile(join(process.cwd(), 'tests/fixtures/diagrams', name), 'utf8');

test.describe('diagram diff', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('compare with file shows shape changes per page and writes nothing', async ({ app: page }) => {
    await boot(page);
    const oldText = await fixture('compare_old.drawio');
    const newText = await fixture('compare_new.drawio');
    await seed(page, { 'Old.drawio': oldText, 'New.drawio': newText });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Old.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    // The command asks for the second file in the picker.
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:compare-with-file'));
    await page.keyboard.type('New.drawio');
    await page.keyboard.press('Enter');
    const view = page.getByTestId('diagram-diff');
    await expect(view).toBeVisible();
    const counts = view.getByTestId('diagram-diff-page-count');
    await expect(counts).toHaveText(['5', '0']);
    await expect(view.getByTestId('diagram-diff-hidden')).toHaveText('1 layout change hidden');
    const rows = view.locator('.dgd-row');
    await expect(rows).toHaveCount(5);
    await expect(view.locator('.dgd-list')).toContainText("Relabeled: 'Auth' to 'Auth service'");
    await expect(view.locator('.dgd-list')).toContainText('Reconnected');
    await expect(view.locator('.dgd-list')).toContainText('fillColor #dae8fc to #d5e8d4');
    // Both canvases load read-only and mark the changed shapes.
    const frames = view.locator('.dgd-stage iframe');
    await expect(frames).toHaveCount(2);
    for (const i of [0, 1]) await expect(frames.nth(i).contentFrame().locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
    // Selecting a row selects the shape in the new canvas; Next change walks the list in order.
    await rows.filter({ hasText: 'Shape: Auth service' }).click();
    await expect(rows.filter({ hasText: 'Shape: Auth service' })).toHaveClass(/is-active/);
    await view.getByRole('button', { name: 'Next change' }).click();
    await expect(view.locator('.dgd-pos')).toHaveText(/Change \d of 5/);
    // The layout toggle shows the moved note on the second page.
    await view.getByLabel('Hide layout changes').uncheck();
    await expect(counts).toHaveText(['5', '1']);
    await view.locator('.dgd-page').nth(1).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Moved');
    // Nothing was written.
    expect(await page.evaluate(() => window.__tessera!.vault.read('Old.drawio'))).toBe(oldText);
    expect(await page.evaluate(() => window.__tessera!.vault.read('New.drawio'))).toBe(newText);
  });

  test('a file that cannot be read shape by shape falls back with a reason', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'A.drawio': await fixture('compare_old.drawio'), 'Broken.drawio': '<mxfile><diagram id="x">%%%not base64' });
    await page.evaluate(() => window.__tessera!.workspace.openView('diagram-compare', { state: { old: 'A.drawio', new: 'Broken.drawio' }, target: 'tab' }));
    await expect(page.locator('.dgd-fallback')).toContainText('cannot be compared shape by shape');
  });
});
