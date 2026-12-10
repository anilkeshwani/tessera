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

type SettingsApp = {
  fs: { kind: string; vaultId: string; writeText(p: string, d: string): Promise<void> };
  settings: { set(...a: unknown[]): void; flush(): Promise<void>; store: { editor: { tabSize: number } } };
};
const FILE = '.tessera/settings.json';
const restored = (page: import('@playwright/test').Page) => page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);

test('a setting whose write is still in flight when the page reloads is kept', async ({ app: page }) => {
  await boot(page);
  await page.evaluate(() => {
    const a = window.__tessera! as unknown as SettingsApp;
    a.fs.writeText = () => new Promise(() => {});
    a.settings.set('editor', 'tabSize', 7);
    void a.settings.flush();
    location.reload();
  });
  await restored(page);
  expect(await page.evaluate(() => window.__tessera!.settings.store.editor.tabSize)).toBe(7);
});

test('a stash is removed once the settings file is written', async ({ app: page }) => {
  await boot(page);
  await page.evaluate(async (file) => {
    const a = window.__tessera! as unknown as SettingsApp;
    localStorage.setItem(`tessera:settings-stash:${a.fs.kind}:${a.fs.vaultId}:${file}`, JSON.stringify({ t: Date.now(), v: {} }));
    a.settings.set('editor', 'tabSize', 5);
    await a.settings.flush();
  }, FILE);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tessera:settings-stash:')))).toEqual([]);
});

test('a newer stash is not applied over a settings file that does not parse, and is kept', async ({ app: page }) => {
  await boot(page);
  const key = await page.evaluate(async (file) => {
    const a = window.__tessera! as unknown as SettingsApp;
    await a.fs.writeText(file, '{"editor": {"tabSize"');
    a.settings.flush = async () => {};
    const k = `tessera:settings-stash:${a.fs.kind}:${a.fs.vaultId}:${file}`;
    localStorage.setItem(k, JSON.stringify({ t: Date.now() + 60_000, v: { editor: { tabSize: 9 } } }));
    return k;
  }, FILE);
  await page.reload();
  await restored(page);
  expect(await page.evaluate(() => window.__tessera!.settings.store.editor.tabSize)).not.toBe(9);
  expect(await page.evaluate((k) => localStorage.getItem(k) !== null, key)).toBe(true);
});

test('forgetting a vault removes its stashes', async ({ app: page }) => {
  await boot(page);
  const id = await page.evaluate(() => (window.__tessera! as unknown as SettingsApp).fs.vaultId);
  await page.evaluate((id) => {
    for (const w of ['settings', 'layout']) localStorage.setItem(`tessera:${w}-stash:opfs:${id}:f.json`, '{}');
  }, id);
  await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
  await page.waitForSelector('.start-vault');
  await page.locator('.start-vault').hover();
  await page.getByRole('button', { name: /^Remove .* from the list$/ }).click();
  await expect(page.locator('.start-vault')).toHaveCount(0);
  const left = await page.evaluate((id) => Object.keys(localStorage).filter((k) => k.includes(`-stash:opfs:${id}:`)), id);
  expect(left).toEqual([]);
});
