import { expect, test } from './harness';
import { boot, seed, showExplorer } from './qa_helpers';

// Settings reach settings.json 400 ms after a change (the explorer adds its own delay before that), and
// the OPFS write that `pagehide` starts does not finish before the page goes away.

const ROW = '.fx-list .vlist-row .fx-row[data-path="Reload Folder"]';

test('a folder expanded just before a reload is still expanded', async ({ app: page }) => {
  await boot(page);
  await seed(page, { 'Reload Folder/inside.md': 'x' });
  await showExplorer(page);
  await expect(page.locator(ROW)).toHaveAttribute('aria-expanded', 'false');
  // The reload starts in the same task as the click, so no debounce or async write can land first.
  await page.evaluate((sel) => {
    document.querySelector<HTMLElement>(sel)!.click();
    location.reload();
  }, ROW);
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  await showExplorer(page);
  await expect(page.locator(ROW)).toHaveAttribute('aria-expanded', 'true');
});

test('a setting changed just before a reload is kept, and a newer settings file wins', async ({ app: page }) => {
  await boot(page);
  await page.evaluate(() => {
    (window.__tessera!.settings.set as (...a: unknown[]) => void)('editor', 'tabSize', 7);
    location.reload();
  });
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  expect(await page.evaluate(() => window.__tessera!.settings.store.editor.tabSize)).toBe(7);
  await page.evaluate(async () => {
    const s = window.__tessera!.settings;
    (s.set as (...a: unknown[]) => void)('editor', 'tabSize', 3);
    await s.flush();
    // A stash from before that save.
    const key = `tessera:settings-stash:${window.__tessera!.vault.cacheName}:.tessera/settings.json`;
    localStorage.setItem(key, JSON.stringify({ t: 1, v: { editor: { tabSize: 9 } } }));
  });
  await page.reload();
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  expect(await page.evaluate(() => window.__tessera!.settings.store.editor.tabSize)).toBe(3);
});
