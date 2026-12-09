import { expect, test } from '@playwright/test';
import { buildApp, launch, makeSmokeVault, waitForWorkspace, type Launched } from './electron_harness';
import { makeSyntheticPdf } from '../../src/features/pdf/synthetic';

let ctx: Launched;

test.beforeAll(async () => {
  buildApp();
  ctx = await launch({ vault: makeSmokeVault() });
  await waitForWorkspace(ctx.page);
});

test.afterAll(async () => {
  await ctx?.app.close();
});

test('the PDF reader loads its worker, fonts and text layer under the app origin without CSP violations', async () => {
  const { page } = ctx;
  await page.evaluate(() => {
    const w = window as unknown as { __viol: string[] };
    w.__viol = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__viol.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const b64 = Buffer.from(makeSyntheticPdf({ pages: 40, title: 'Electron check', figures: [1] })).toString('base64');
  await page.evaluate(async (data) => {
    const app = window.__tessera!;
    await app.vault.create('Electron check.pdf', Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    await app.workspace.openFile('Electron check.pdf');
  }, b64);
  await expect(page.locator('.pdf-page.is-drawn').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.pdf-page[data-page="1"] .textLayer')).toContainText('Tessera reads this synthetic document.');
  await expect(page.locator('.pdf-page-total')).toHaveText('/ 40');
  const violations = await page.evaluate(() => (window as unknown as { __viol: string[] }).__viol);
  expect(violations).toEqual([]);
});
