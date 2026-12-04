import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { expect, ORIGIN, test } from './harness';

/*
 * Shell layout options (src/features/skin/shell): each test turns one option on with the default
 * theme, checks structure and reachability, then turns it off and checks the DOM is today's.
 */

const SHOTS = process.env.SKIN_SHOTS_DIR;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

/** Sets the user's layout overrides, as the appearance settings do; the theme controller applies them and loads the skin modules. */
const DEFAULTS = { ribbon: 'show', focusTile: 'off', statusBar: 'standard', keyLegends: 'off', palette: 'list', startScreen: 'standard' };

async function setLayout(page: Page, layout: Record<string, string>): Promise<void> {
  await page.evaluate((l) => window.__tessera!.settings.set('appearance', 'layout' as never, l as never), { ...DEFAULTS, ...layout });
  await page.waitForTimeout(200);
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
  await page.waitForTimeout(80);
}

async function shots(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  for (const t of ['light', 'dark'] as const) {
    await setTheme(page, t);
    await page.screenshot({ path: `${SHOTS}/${name}-${t}.png` });
  }
  await setTheme(page, 'light');
}

/** The start screen has no settings; it follows the system scheme. */
async function startShots(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  for (const t of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: t });
    await page.waitForTimeout(80);
    await page.screenshot({ path: `${SHOTS}/${name}-${t}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function seedAndOpen(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const files: Record<string, string> = {
      'Field notes/Plot C crustose growth.md': '# Plot C: crustose growth, season 3\n\nPlot C holds twelve thalli of a grey crustose lichen on a north-facing granite shelf. See [[Plot B shading trial]] and [[Salt spray exposure log]].\n\n## Summary\n\nMean radial growth rate this season is 0.61 mm per year.\n\n## Measurements\n\nRadius is the mean of four traced axes.\n',
      'Field notes/Plot B shading trial.md': '# Plot B shading trial\n\nCompare against [[Plot C crustose growth]].\n',
      'Field notes/Salt spray exposure log.md': '# Salt spray exposure log\n',
      'Methods/Caliper calibration.md': '# Caliper calibration\n',
    };
    for (const [p, t] of Object.entries(files)) if (!app.vault.exists(p)) await app.vault.create(p, t);
    await app.workspace.openFile('Field notes/Plot C crustose growth.md');
  });
  await page.waitForSelector('.cm-content');
  // Backlink counts settle once the index has the new notes; compare markup only after that.
  await expect(page.locator('.bl-status')).toHaveAttribute('title', /^1 link from 1 note/, { timeout: 10_000 });
}

/** The shell's markup with volatile bits (tooltips, timers) left out, for before and after comparisons. */
async function shellMarkup(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector('.ws-root')!.cloneNode(true) as HTMLElement;
    root.querySelectorAll('.cm-editor').forEach((e) => (e.replaceChildren(), e.classList.remove('cm-focused')));
    return root.outerHTML;
  });
}

test.describe('shell layout options', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('ribbon hidden: mode bar, overflow menu, every ribbon action reachable; off restores the DOM', async ({ app: page }) => {
    await boot(page);
    await seedAndOpen(page);
    await page.mouse.move(600, 400);
    const before = await shellMarkup(page);
    await expect(page.locator('.ws-ribbon')).toBeVisible();

    await setLayout(page, { ribbon: 'hidden' });
    await expect(page.locator('.ws-ribbon')).toBeHidden();
    const more = page.locator('.ws-sidebar.is-left [data-testid=ribbon-overflow]');
    await expect(more).toBeVisible();
    // The mode bar labels each pane.
    const label = await page.locator('.ws-sidebar.is-left .ws-pane-tabs .icon-btn').first().evaluate((el) => getComputedStyle(el, '::after').content);
    expect(label).toBe('"Files"');
    await shots(page, 'ribbon-hidden');

    // Every ribbon action, plus switch vault and settings, is in the overflow menu.
    const titles = await page.evaluate(() => (window.__tessera!.workspace as unknown as { ribbonList(): { title: string }[] }).ribbonList().map((a) => a.title));
    expect(titles.length).toBeGreaterThan(3);
    await more.click();
    const items = page.locator('.menu .menu-item-label');
    await expect(items.first()).toBeVisible();
    const labels = await items.allTextContents();
    for (const t of [...titles, 'Switch vault', 'Settings']) expect(labels).toContain(t);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/ribbon-hidden-menu-light.png` });
    // Run one from the menu: the command palette opens.
    await page.locator('.menu .menu-item', { hasText: 'Open command palette' }).click();
    await expect(page.locator('.modal-suggest')).toBeVisible();
    await page.keyboard.press('Escape');
    // Settings from the menu.
    await more.click();
    await page.locator('.menu .menu-item', { hasText: 'Settings' }).click();
    await expect(page.locator('.settings-modal, .modal-settings, [data-testid=settings-window]').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Keyboard: the overflow button is a focusable button that opens the menu.
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.menu')).toBeVisible();
    await page.keyboard.press('Escape');

    // Collapsed sidebar: the shell's own toggle reopens it.
    await page.locator('.ws-sidebar.is-left .ws-sidebar-collapse').click();
    await expect(page.locator('.ws-left-toggle')).toBeVisible();
    await page.locator('.ws-left-toggle').click();
    await expect(more).toBeVisible();

    // A narrow sidebar moves segments that do not fit at their minimum into the pane menu.
    const fits = async () =>
      page.locator('.ws-sidebar.is-left .ws-pane-tabs [data-pane]').evaluateAll((els) => els.every((e) => e.getBoundingClientRect().width >= 55));
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(s: string, w: number): void }).setSidebarWidth('left', 190));
    await page.waitForTimeout(150);
    expect(await fits()).toBe(true);
    await expect(page.locator('.ws-sidebar.is-left .ws-pane-more')).toHaveCount(1);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(s: string, w: number): void }).setSidebarWidth('left', 272));
    await page.waitForTimeout(150);
    expect(await fits()).toBe(true);

    await setLayout(page, {});
    await expect(page.locator('.ws-ribbon')).toBeVisible();
    await expect(page.locator('.skin-mode-more')).toHaveCount(0);
    await page.mouse.move(600, 400);
    expect(await shellMarkup(page)).toBe(before);
  });

  test('status bar readout: band figures, latency after typing; off restores the DOM', async ({ app: page }) => {
    await boot(page);
    await seedAndOpen(page);
    const justify = await page.evaluate(() => getComputedStyle(document.querySelector('.ws-status')!).justifyContent);
    await setLayout(page, { statusBar: 'readout' });
    const status = page.locator('.ws-status');
    await expect(status.locator('[data-item="readout:cursor"]')).toContainText(/Ln \d+ Col \d+/);
    await expect(status.locator('[data-item="readout:selection"]')).toContainText('selected');
    await expect(status.locator('[data-item="readout:links"]')).toContainText('2 links');
    await expect(status.locator('[data-item="readout:saved"]')).toContainText(/saved [\d.]+ (s|min) ago/);
    // Other features' items stay.
    await expect(status.locator('[data-item="editor:word-count"]')).toContainText('words');
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ok', { delay: 40 });
    await expect(status.locator('[data-item="readout:latency"]')).toContainText(/key to paint \d+ ms/);
    await expect(status.locator('[data-item="readout:latency"] .ro-spark i').first()).toBeVisible();
    await shots(page, 'readout');
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
    await setLayout(page, {});
    await expect(status.locator('[data-item^="readout:"]')).toHaveCount(0);
    await page.mouse.move(600, 400);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ws-status')!).justifyContent)).toBe(justify);
  });

  test('key legends: holding the key shows caps on bound controls, any key clears them; tabs carry numbers', async ({ app: page }) => {
    await boot(page);
    await seedAndOpen(page);
    const before = await shellMarkup(page);
    await setLayout(page, { keyLegends: 'on' });
    const num = await page.locator('.ws-tab .ws-tab-title').first().evaluate((el) => getComputedStyle(el, '::before').content);
    expect(num).toContain('counter(skin-tab)');
    const holdKey = await page.evaluate(() => (window.__tessera!.platform.isApple ? 'Meta' : 'Control'));
    await page.keyboard.down(holdKey);
    await expect(page.locator('.skin-legends .skin-legend').first()).toBeVisible({ timeout: 2000 });
    const caps = await page.locator('.skin-legend').allTextContents();
    expect(caps.length).toBeGreaterThan(2);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/key-legends-light.png` });
    await page.keyboard.up(holdKey);
    await expect(page.locator('.skin-legends')).toHaveCount(0);
    // Another key while holding cancels at once.
    await page.keyboard.down(holdKey);
    await page.waitForTimeout(600);
    await page.keyboard.press('Shift');
    await expect(page.locator('.skin-legends')).toHaveCount(0);
    await page.keyboard.up(holdKey);
    await setLayout(page, {});
    expect(await page.locator('.ws-tab .ws-tab-title').first().evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
    await page.mouse.move(600, 400);
    expect(await shellMarkup(page)).toBe(before);
  });

  test('palette index: rows get leaders in the command palette and in the quick switcher', async ({ app: page }) => {
    await boot(page);
    await setLayout(page, { palette: 'index' });
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(page.locator('.modal-suggest .suggest-item').first()).toBeVisible();
    const leader = await page.locator('.modal-suggest .sg-row-text').first().evaluate((el) => getComputedStyle(el, '::after').borderBottomStyle);
    expect(leader).toBe('dotted');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.suggest-item.is-selected')).toHaveCount(1);
    await shots(page, 'palette-index');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    await expect(page.locator('.modal-suggest .suggest-item').first()).toBeVisible();
    expect(await page.locator('.modal-suggest .sg-row-text').first().evaluate((el) => getComputedStyle(el, '::after').borderBottomStyle)).toBe('dotted');
    await page.keyboard.press('Escape');
    await setLayout(page, {});
  });

  test('focus tile: one lit tile follows focus, hollow tiles on unfocused selections; off leaves no marks', async ({ app: page }) => {
    await boot(page);
    await seedAndOpen(page);
    await setLayout(page, { focusTile: 'on' });
    await page.locator('.cm-content').click();
    await expect(page.locator('.ws-group[data-focus-within="true"]')).toHaveCount(1);
    const caret = await page.locator('.cm-editor.cm-focused .cm-scroller').evaluate((el) => getComputedStyle(el, '::after').content);
    expect(caret).toBe('""');
    await shots(page, 'focus-tile-editor');
    // Focus the file list: the group loses its mark, the sidebar gains it.
    await page.locator('.fx-list').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-focus-within="true"]')).toHaveCount(1);
    await expect(page.locator('.ws-sidebar.is-left[data-focus-within="true"]')).toHaveCount(1);
    await shots(page, 'focus-tile-explorer');
    // A modal takes the mark and gives it back when it closes.
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(page.locator('[data-focus-within="true"]:has(.suggest-input)')).toHaveCount(1);
    await expect(page.locator('[data-focus-within="true"]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-focus-within="true"]')).toHaveCount(1);
    await setLayout(page, {});
    await expect(page.locator('[data-focus-within]')).toHaveCount(0);
  });

  test('mosaic summary: written while a vault is open, drawn by the start screen after it closes', async ({ app: page }) => {
    await boot(page);
    await setLayout(page, { startScreen: 'mosaic' });
    // The writer's first pass runs five seconds after the vault opens with the option on.
    await expect
      .poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tessera:vault-mosaic:')).length), { timeout: 10_000 })
      .toBe(1);
    const stored = await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('tessera:vault-mosaic:'))!)!);
    expect(stored).not.toMatch(/Welcome|Start here|\.md/);
    // Closing the vault leaves the layout on <html>, so the start screen mounts as a mosaic.
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-vault[data-vault]');
    await expect(page.locator('.start-mosaic i').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.start-vault-tile').first()).toBeHidden();
    await startShots(page, 'start-mosaic');
  });

  test('start screen title page restyles and off restores', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { onSwitchVault: () => void }).onSwitchVault());
    await page.waitForSelector('.start-vault[data-vault]');
    const plainSize = await page.locator('.start-title').evaluate((el) => getComputedStyle(el).fontSize);
    await page.evaluate(() => (document.documentElement.dataset.layoutStartScreen = 'title-page'));
    await startShots(page, 'start-title-page');
    const titleSize = await page.locator('.start-title').evaluate((el) => getComputedStyle(el).fontSize);
    expect(parseFloat(titleSize)).toBeGreaterThan(parseFloat(plainSize));
    await page.evaluate(() => delete document.documentElement.dataset.layoutStartScreen);
    expect(await page.locator('.start-title').evaluate((el) => getComputedStyle(el).fontSize)).toBe(plainSize);
  });

  test('instrument combination: ribbon, focus tile, readout and key legends together', async ({ app: page }) => {
    await boot(page);
    await seedAndOpen(page);
    await setLayout(page, { ribbon: 'hidden', focusTile: 'on', statusBar: 'readout', keyLegends: 'on' });
    await page.locator('.cm-content').click();
    await page.keyboard.press('End');
    await expect(page.locator('[data-item="readout:cursor"]')).toContainText('Ln');
    await expect(page.locator('[data-testid=ribbon-overflow]')).toHaveCount(1);
    await shots(page, 'instrument-combined');
    await setLayout(page, {});
    await expect(page.locator('.skin-mode-more, [data-item^="readout:"], [data-focus-within]')).toHaveCount(0);
  });
});
