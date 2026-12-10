import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, seed, test } from './panes_harness';

test.describe('copy as Mermaid', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('exports the page with a report of what changed', async ({ app: page }) => {
    await boot(page);
    const src = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/mermaid_source.drawio'), 'utf8');
    await seed(page, { 'Checkout.drawio': src });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Checkout.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => window.__tessera!.commands.execute('diagrams:copy-as-mermaid'));
    const dialog = page.getByRole('dialog', { name: 'Copy page as Mermaid' });
    const text = dialog.getByLabel('Mermaid source');
    await expect(text).toHaveValue(/flowchart/);
    expect(await text.inputValue()).toBe([
      'flowchart LR',
      '  n_start(("Start"))',
      '  subgraph g_payments["Payments"]',
      '    n_charge_card("Charge card")',
      '    n_paid{"Paid?"}',
      '  end',
      '  n_orders[("Orders")]',
      '  n_start --> n_charge_card',
      '  n_charge_card -.->|"then"| n_paid',
      '  n_paid --> n_orders',
      '',
    ].join('\n'));
    const report = dialog.getByLabel('Report');
    await expect(report.getByRole('alert')).toHaveText('1 connector is not in the text');
    await expect(report).toContainText('Layer Drafts');
    await expect(report).toContainText('an endpoint is hidden or not exported');
    await expect(report).toContainText('arrowhead at the start, written reversed');
    await expect(report).toContainText('label formatting dropped');
    // Clicking a report row selects that cell behind the dialog.
    await report.getByRole('button', { name: /Charge card/ }).click();
    await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as HTMLElement & { dgSession: { selection(): { ids: string[] } } }).dgSession.selection().ids)).toEqual(['pay']);
    // Nothing was written.
    expect(await page.evaluate(() => window.__tessera!.vault.read('Checkout.drawio'))).toBe(src);
  });
});
