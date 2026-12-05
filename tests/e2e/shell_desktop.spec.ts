import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

/** Opens the app and gets to a vault, creating the demo vault when the start screen shows. */
async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) {
    await page.click('[data-testid=create-demo]');
  }
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

async function mod(page: Page): Promise<string> {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  return apple ? 'Meta' : 'Control';
}

async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) if (!app.vault.exists(p)) await app.vault.create(p, t);
  }, files);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(150);
  // SHELL_SCREENS_DIR redirects shots when other runs share test-results/.
  await page.screenshot({ path: `${process.env.SHELL_SCREENS_DIR ?? 'test-results/screens'}/${name}.png` });
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
  await page.waitForTimeout(50);
}

test.describe('desktop shell', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('boots to a vault and lists files', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Shell test/Alpha.md': '# Alpha\n\nFirst note.', 'Shell test/Beta.md': 'Beta' });
    await expect(page.locator('.fx-row').first()).toBeVisible();
    await expect.poll(() => page.locator('.fx-row .fx-name').allTextContents()).toContain('Shell test');
  });

  test('opens a file in a tab from the explorer', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': '# Alpha\n\nFirst note.' });
    await page.locator('.fx-row[data-path="Alpha.md"]').click();
    await expect(page.locator('.ws-tab.is-active .ws-tab-title')).toHaveText('Alpha');
    expect(await page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Alpha.md');
  });

  test('creates a new note with the hotkey', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.locator('.ws-group-body').first().click({ position: { x: 5, y: 5 } });
    await page.keyboard.press(`${m}+n`);
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toMatch(/^Untitled( \d+)?\.md$/);
    await expect(page.locator('.fx-row[data-path^="Untitled"]').first()).toBeVisible();
  });

  test('renames the current file from the view header', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Gamma.md': 'gamma' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Gamma.md'));
    await page.locator('.ws-crumb-title').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Delta');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.exists('Delta.md'))).toBe(true);
    await expect(page.locator('.ws-tab.is-active .ws-tab-title')).toHaveText('Delta');
  });

  test('command palette runs a command', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.locator('body').click({ position: { x: 600, y: 400 } });
    await page.keyboard.press(`${m}+Shift+p`);
    await expect(page.locator('.suggest-input')).toBeFocused();
    await page.keyboard.type('split right');
    await expect(page.locator('.suggest-item').first()).toContainText('Split right');
    await page.keyboard.press('Enter');
    await expect(page.locator('.ws-group')).toHaveCount(2);
  });

  test('quick switcher opens a note', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Projects/Zebra crossing.md': 'z' });
    const m = await mod(page);
    await page.locator('body').click({ position: { x: 600, y: 400 } });
    await page.keyboard.press(`${m}+p`);
    await page.keyboard.type('zebcro');
    await expect(page.locator('.suggest-item').first()).toContainText('Zebra crossing');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Projects/Zebra crossing.md');
  });

  test('splits right from the tab menu and drags a resizer', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': 'a' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Alpha.md'));
    await page.locator('.ws-tab.is-active').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Split right' }).click();
    await expect(page.locator('.ws-group')).toHaveCount(2);
    const handle = page.locator('.ws-resizer').first();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 120, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    const widths = await page.locator('.ws-group').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
    expect(widths[0]).toBeLessThan(widths[1]);
  });

  test('settings and layout persist after reopening', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': 'a' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Alpha.md'));
    const m = await mod(page);
    await page.keyboard.press(`${m}+,`);
    await page.locator('.settings-nav-item[data-tab="appearance"]').click();
    await page.locator('.seg-item', { hasText: 'Dark' }).click();
    await expect(page.locator('html')).toHaveClass(/theme-dark/);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(900);
    const kind = await page.evaluate(() => window.__tessera!.fs.kind);
    if (kind === 'memory') {
      await page.evaluate(() => window.__tesseraReopen!());
    } else {
      await page.reload();
    }
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await expect(page.locator('html')).toHaveClass(/theme-dark/);
    await expect(page.locator('.ws-tab.is-active .ws-tab-title')).toHaveText('Alpha');
  });

  test('context menu takes focus and runs items from the keyboard', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': 'a' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Alpha.md'));
    await page.locator('.ws-tab.is-active').click({ button: 'right' });
    await expect(page.locator('.menu')).toBeFocused();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('ArrowDown');
      if ((await page.locator('.menu-item.is-focused').textContent())?.includes('Split right')) break;
    }
    await page.keyboard.press('Enter');
    await expect(page.locator('.ws-group')).toHaveCount(2);
  });

  test('Cmd+B toggles the left sidebar outside the editor', async ({ app: page }) => {
    await boot(page);
    const open = () => page.evaluate(() => !document.querySelector('.ws-sidebar.is-left')!.classList.contains('is-collapsed'));
    const before = await open();
    await page.locator('.ws-status').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(open).toBe(!before);
  });

  test('F2 in the explorer renames the focused row inline', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': 'a', 'Beta.md': 'b' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Alpha.md'));
    // Clicking a file opens it, and the editor takes focus once the note loads, which on a slow
    // machine lands after any focus the test sets. Wait for the editor, then focus the tree.
    await page.locator('.fx-row[data-path="Beta.md"]').click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Beta.md');
    await expect(page.locator('.ws-leaf-content .cm-content').first()).toContainText('b');
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.cm-editor'))).toBe(true);
    await page.locator('.fx-list').focus();
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.fx-list'))).toBe(true);
    await page.keyboard.press('F2');
    await expect(page.locator('.fx-row[data-path="Beta.md"] input')).toBeVisible();
    await expect(page.locator('.modal')).toHaveCount(0);
  });

  test('pinned commands from the shortcut editor lead the palette', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-search-input').fill('split down');
    await page.locator('.kb-row[data-command="workspace:split-down"]').first().click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Pin to command palette' }).click();
    await page.locator('.ws-status').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('ControlOrMeta+Shift+p');
    await expect(page.locator('.suggest-item').first()).toContainText('Split down');
  });

  test('chrome variants', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Alpha.md': '# Alpha' });
    await page.evaluate(async () => {
      const app = window.__tessera!;
      app.workspace.registerPane({ id: 'shell-test-outline', title: 'Outline', icon: 'list', side: 'right', component: () => document.createTextNode('Pane body') as unknown as never });
      await app.workspace.openFile('Alpha.md');
      app.workspace.toggleSidebar('right', true);
    });
    await shot(page, 'desktop-right-open-light');
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', false));
    await expect(page.locator('.ws-right-toggle')).toBeVisible();
    await shot(page, 'desktop-right-collapsed-light');
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', false));
    await expect(page.locator('.ws-ribbon')).toBeHidden();
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', false));
    await expect(page.locator('.ws-left-toggle')).toBeVisible();
    await shot(page, 'desktop-no-ribbon-light');
    await page.locator('.ws-left-toggle').click();
    await expect(page.locator('.ws-sidebar.is-left .ws-sidebar-collapse')).toBeVisible();
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', true));
    await page.evaluate(() => document.body.classList.add('is-electron-mac'));
    await expect(page.locator('.ws-ribbon-items [data-ribbon-item="view:file-explorer"]')).toBeVisible();
    await shot(page, 'desktop-electron-mac-light');
  });

  test('screenshots', async ({ app: page }) => {
    await boot(page);
    await seed(page, {
      'Projects/Roadmap.md': '# Roadmap\n\n- [ ] Ship the shell\n- [x] Draw the tiles\n',
      'Projects/Ideas.md': 'Ideas',
      'Journal/2026-12-01.md': 'Entry',
      'Assets/diagram.png': 'x',
      'Reading list.md': 'Books',
    });
    await page.evaluate(async () => {
      const ws = window.__tessera!.workspace;
      await ws.openFile('Projects/Roadmap.md');
      await ws.openFile('Reading list.md', { target: 'tab' });
      await ws.openFile('Projects/Roadmap.md', { target: 'split-right' });
    });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await shot(page, `desktop-${theme}`);
    }
    await setTheme(page, 'light');
    await page.keyboard.press('ControlOrMeta+Shift+p');
    await shot(page, 'desktop-palette-light');
    await page.keyboard.press('Escape');
    await page.locator('.fx-row').first().click({ button: 'right' });
    await shot(page, 'desktop-menu-light');
    await page.keyboard.press('Escape');
    await setTheme(page, 'dark');
    await page.keyboard.press('ControlOrMeta+p');
    await shot(page, 'desktop-switcher-dark');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
    await page.waitForSelector('.settings-content-body .setting-row');
    await shot(page, 'desktop-settings-dark');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.ui.openSettings('hotkeys'));
    await page.waitForSelector('.kb-settings');
    await setTheme(page, 'light');
    await shot(page, 'desktop-hotkeys-light');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.workspace.openView('empty', { target: 'tab' }));
    await shot(page, 'desktop-newtab-light');
    await page.locator('.ws-ribbon [data-ribbon-item="manage"]').click();
    await page.getByRole('menuitem', { name: /^Switch vault/ }).click();
    await page.waitForSelector('.start-panel');
    await shot(page, 'desktop-start-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'desktop-start-dark');
  });
});
