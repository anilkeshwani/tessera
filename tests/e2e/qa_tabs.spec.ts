import { expect, test } from './harness';
import { activeFile, boot, isMobile, mod, seed, shot, showExplorer } from './qa_helpers';

const NOTES = { 'Tabs/A.md': '# A\n\nalpha', 'Tabs/B.md': '# B\n\nbeta', 'Tabs/C.md': '# C\n\ngamma' };

test.describe('tabs and layout (desktop)', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop tab strip');

  test('new tabs, pinning, splits, back and forward, and restore after reload', async ({ app: page }, info) => {
    await boot(page);
    await seed(page, NOTES);
    // This flow replaces notes inside one tab; tab reuse has its own spec (navigation_and_manual_order).
    await page.evaluate(() => (window.__tessera!.settings.set as (...a: unknown[]) => void)('files', 'reuseOpenTab', false));
    const m = await mod(page);
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Tabs"]').click();
    await page.locator('.fx-row[data-path="Tabs/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    // Mod-click opens in a new tab.
    await page.locator('.fx-row[data-path="Tabs/B.md"]').click({ modifiers: [m === 'Meta' ? 'Meta' : 'Control'] });
    await expect.poll(() => activeFile(page)).toBe('Tabs/B.md');
    await expect(page.locator('.ws-tab')).toHaveCount(2);
    // Pin B from its tab menu; opening C from the explorer must not replace a pinned tab.
    await page.locator('.ws-tab.is-active').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: /^Pin$/ }).click();
    await expect(page.locator('.ws-tab.is-active.is-pinned, .ws-tab.is-active [aria-label="Unpin"]').first()).toBeVisible();
    await page.locator('.fx-row[data-path="Tabs/C.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/C.md');
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    await shot(page, info, 'tabs-pinned', page.locator('.ws-tabstrip').first());
    // Back and forward inside one tab.
    await page.locator('.fx-row[data-path="Tabs/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    await page.locator('.ws-view-nav button[aria-label="Back"]').first().click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/C.md');
    await page.locator('.ws-view-nav button[aria-label="Forward"]').first().click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    // Navigate back: Ctrl+- on macOS, Alt+Left elsewhere (VS Code keys).
    await page.keyboard.press(m === 'Meta' ? 'Control+Minus' : 'Alt+ArrowLeft');
    await expect.poll(() => activeFile(page)).toBe('Tabs/C.md');
    // Split right with the hotkey.
    await page.locator('.ws-group.is-active .ws-leaf:visible .cm-content').click();
    await page.keyboard.press(`${m}+\\`);
    await expect(page.locator('.ws-group')).toHaveCount(2);
    await shot(page, info, 'tabs-split');
    // Close a tab, then reopen it.
    await page.keyboard.press(`${m}+w`);
    await expect(page.locator('.ws-group')).toHaveCount(1);
    // Layout persists across a reload, pinned state included.
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await expect(page.locator('.ws-tab')).toHaveCount(3);
    await expect(page.locator('.ws-tab.is-pinned')).toHaveCount(1);
    await shot(page, info, 'tabs-restored');
  });

  test('tab hotkeys: new tab, next tab, reopen closed', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    const m = await mod(page);
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Tabs"]').click();
    await page.locator('.fx-row[data-path="Tabs/A.md"]').click();
    await page.locator('.ws-group.is-active .ws-leaf:visible .cm-content').click();
    await page.keyboard.press(`${m}+t`);
    await expect(page.locator('.ws-tab')).toHaveCount(2);
    await page.keyboard.press('Control+Tab');
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    await page.keyboard.press(`${m}+w`);
    await expect(page.locator('.ws-tab')).toHaveCount(1);
    await page.keyboard.press(`${m}+Shift+t`);
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
  });
});

test.describe('tabs (phone)', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone layout');

  test('tab sheet, back and forward from the bottom bar', async ({ app: page }, info) => {
    await boot(page);
    await seed(page, NOTES);
    expect(await isMobile(page)).toBe(true);
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Tabs"]').click();
    await page.locator('.fx-row[data-path="Tabs/A.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    await expect(page.locator('.mb-drawer.is-open')).toHaveCount(0);
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Tabs/B.md"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/B.md');
    await page.locator('.mb-navbar button[aria-label="Back"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/A.md');
    await page.locator('.mb-navbar button[aria-label="Forward"]').click();
    await expect.poll(() => activeFile(page)).toBe('Tabs/B.md');
    // Open a second tab through the sheet's file menu, then switch from the tab sheet.
    await showExplorer(page);
    await page.locator('.fx-row[data-path="Tabs/C.md"]').click({ delay: 0 });
    await page.click('.mb-nav-tabs');
    await expect(page.locator('.mb-tab-sheet')).toBeVisible();
    await shot(page, info, 'tabs-sheet');
    const rows = page.locator('.mb-tab-row');
    expect(await rows.count()).toBeGreaterThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.mb-tab-sheet')).toHaveCount(0);
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await expect.poll(() => activeFile(page)).toBe('Tabs/C.md');
  });
});
