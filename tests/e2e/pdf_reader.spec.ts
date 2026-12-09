import { expect, test } from './harness';
import { openGuide, PDF_PATH, selectPhrase, waitForPages } from './pdf_support';

const SHOTS = process.env.PDF_SHOTS;

test('opens a PDF in the reader with selectable text and no network requests', async ({ app: page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith('http://localhost:4173/')) external.push(r.url());
  });
  await openGuide(page);
  await expect(page.locator('.pdf-page-total')).toHaveText('/ 12');
  const text = await page.locator('.pdf-page[data-page="1"] .textLayer').textContent();
  expect(text).toContain('Tessera reads this synthetic document.');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/smoke-reader.png` });
  expect(external).toEqual([]);
});

test('highlights a selection with a key and saves it to the sidecar', async ({ app: page }) => {
  await openGuide(page);
  await selectPhrase(page, 1, 'Tessera reads this synthetic document.');
  await expect(page.locator('.pdf-sel-pop')).toBeVisible();
  await page.keyboard.press('h');
  await expect(page.locator('.pdf-page[data-page="1"] .pdf-mark.is-highlight').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__tessera!.vault.exists('Fieldwork/Field guide.annotations.md')), { timeout: 5000 }).toBe(true);
  const sidecar = await page.evaluate(() => window.__tessera!.vault.read('Fieldwork/Field guide.annotations.md'));
  expect(sidecar).toContain('> Tessera reads this synthetic document.');
  expect(sidecar).toContain(`[[Fieldwork/Field guide.pdf#page=1&annotation=`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/smoke-highlight.png` });
  void PDF_PATH;
  void waitForPages;
});
