import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const size = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontSize);

test('note text is the sidebar text size unless the user picks one', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(async () => {
    const t = window.__tessera!;
    await t.vault.create('Size.md', 'Body text.\n');
    await t.workspace.openFile('Size.md', { state: { mode: 'live' } });
  });
  await page.waitForSelector('.md-view[data-mode="live"] .cm-content .cm-line');
  const sidebar = await size(page, '.fx-row');
  expect(await size(page, '.md-view .cm-content')).toBe(sidebar);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Size.md', { state: { mode: 'reading' } }));
  await page.waitForSelector('.md-view[data-mode="reading"] .md-rendered p');
  expect(await size(page, '.md-view .md-rendered p')).toBe(sidebar);

  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'fontSize', 18));
  await expect.poll(() => size(page, '.md-view .md-rendered p')).toBe('18px');
  expect(await size(page, '.fx-row')).toBe(sidebar);
});
