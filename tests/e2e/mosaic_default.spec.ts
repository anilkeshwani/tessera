import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

test.use({ themeSeed: null });

const mosaic = 'builtin:mosaic';
const root = (page: Page) => page.locator('html');
const chrome = (page: Page) => page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor);
const activeTheme = (page: Page) => page.evaluate(() => window.__tessera!.settings.store.appearance.themeName);

for (const [colorScheme, background] of [['light', 'rgb(223, 228, 223)'], ['dark', 'rgb(15, 20, 22)']] as const) {
  test(`the picker and a fresh vault paint Mosaic in ${colorScheme} before the theme controller loads`, async ({ app: page, isMobile }) => {
    await page.emulateMedia({ colorScheme });
    let release!: () => void;
    const controller = new Promise<void>((resolve) => { release = resolve; });
    let served!: () => void;
    const controllerServed = new Promise<void>((resolve) => { served = resolve; });
    await page.route(/\/assets\/controller-[^/]+\.js$/, async (route) => {
      await controller;
      await route.fallback();
      served();
    });
    try {
      await page.goto(ORIGIN);
      await expect(page.locator('.start-panel[data-skin-ready]')).toBeVisible();
      await expect(root(page)).toHaveAttribute('data-layout-start-screen', 'mosaic');
      await expect(root(page)).toHaveClass(`theme-${colorScheme}`);
      expect(await chrome(page)).toBe(background);
      // Phones stack the Mosaic start panel; the shadow is Mosaic's in both layouts.
      await expect(page.locator('.start-panel')).toHaveCSS('display', page.viewportSize()!.width <= 700 ? 'block' : 'grid');
      await expect(page.locator('.start-panel')).not.toHaveCSS('box-shadow', 'none');

      await page.getByRole('button', { name: 'Create new vault' }).click();
      await page.getByPlaceholder('Vault name').fill('Lantern Cove');
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(page.locator('.ws-root')).toBeVisible();
      await expect(root(page)).toHaveAttribute('data-layout-folder-color', 'on');
      expect(await chrome(page)).toBe(background);
      expect(await activeTheme(page)).toBe(mosaic);
      // Phones keep the sidebar in a closed drawer, so the main area stands in for it.
      const position = () => page.locator(isMobile ? '.mb-main' : '.ws-sidebar.is-left .ws-sidebar-body').evaluate((el) => el.getBoundingClientRect().top);
      const initialTop = await position();
      const [alias, token] = await root(page).evaluate((el) => {
        const css = getComputedStyle(el);
        return ['--background-primary', '--bg-primary'].map((name) => css.getPropertyValue(name).trim());
      });
      expect(alias).toBe(token);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await page.evaluate(() => [...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family))).toContain('Figtree');
      release();
      // Phones have no sidebar vault summary to wait on, so they wait for the controller itself.
      if (isMobile) {
        await controllerServed;
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      } else await expect(page.locator('.skin-vault-meta')).toHaveText('0 notes');
      expect(await position()).toBe(initialTop);
      expect(await chrome(page)).toBe(background);
    } finally {
      release();
    }
  });
}

test('the theme cards show Mosaic first and Vanilla persists through reload', async ({ app: page }) => {
  await page.goto(ORIGIN);
  await page.getByTestId('create-demo').click();
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
  const cards = page.locator('.cz-family[aria-label="Tessera"] .cz-card');
  await expect(cards.nth(0)).toHaveAccessibleName('Use theme Mosaic');
  await expect(cards.nth(0).getByText('Default', { exact: true })).toBeVisible();
  await expect(cards.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(cards.nth(0).locator('.cz-swatch-half[data-tiles]')).toHaveCount(2);
  await expect(cards.nth(1)).toHaveAccessibleName('Use theme Vanilla');
  await cards.nth(1).click();
  await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.__tessera!.settings.flush());
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  expect(await activeTheme(page)).toBe('');
  await expect(root(page)).not.toHaveAttribute('data-theme-mosaic');
  await expect(root(page)).not.toHaveAttribute('data-layout-folder-color');
});

test('the custom accent picker follows Mosaic’s dark scheme', async ({ app: page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(ORIGIN);
  await page.getByTestId('create-demo').click();
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
  await expect(page.getByLabel('Custom accent color')).toHaveValue('#8ca6f0');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByLabel('Custom accent color')).toHaveValue('#2d4fa3');
});

test('appearance resets to the Mosaic accent and folder colors', async ({ app: page }) => {
  await page.goto(ORIGIN);
  await page.getByTestId('create-demo').click();
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
  await expect(page.getByLabel('Custom accent color')).toHaveValue('#2d4fa3');
  await page.getByRole('button', { name: 'Accent Oxblood', exact: true }).click();
  await page.getByRole('button', { name: 'Reset accent color to default' }).click();
  await expect(page.getByRole('button', { name: 'Accent from theme' })).toHaveAttribute('aria-pressed', 'true');
  const folderColors = page.getByRole('combobox', { name: 'Folder colors' });
  await expect(folderColors.locator('option').first()).toHaveText('Theme setting (on)');
  await folderColors.selectOption('off');
  await expect(root(page)).not.toHaveAttribute('data-layout-folder-color');
  await page.getByRole('button', { name: 'Reset folder colors to default', exact: false }).click();
  await expect(root(page)).toHaveAttribute('data-layout-folder-color', 'on');
});

test('upgrade uses Mosaic for missing theme keys and keeps stored Vanilla and Mosaic choices', async ({ app: page }) => {
  await page.goto(ORIGIN);
  await page.evaluate(async () => {
    const cases = [undefined, 'other settings', '', 'builtin:mosaic'];
    const vaults = await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults', { create: true });
    const entries = [];
    for (const [i, theme] of cases.entries()) {
      const id = `upgrade-${i}`;
      const dir = await vaults.getDirectoryHandle(id, { create: true });
      if (theme !== undefined) {
        const config = await dir.getDirectoryHandle('.tessera', { create: true });
        const writer = await (await config.getFileHandle('settings.json', { create: true })).createWritable();
        const appearance = theme === 'other settings' ? { fontSize: 18 } : { themeName: theme };
        await writer.write(JSON.stringify({ appearance }));
        await writer.close();
      }
      entries.push({ id, name: `Lantern Cove ${i}`, lastOpened: 0 });
    }
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: entries, lastOpenedId: null }));
    localStorage.setItem('tessera:layout:last', '{}');
    localStorage.removeItem('tessera:last-theme');
  });
  await page.reload();
  for (const [i, wanted] of [mosaic, mosaic, '', mosaic].entries()) {
    await page.getByRole('button', { name: `Open Lantern Cove ${i}`, exact: true }).click();
    await page.waitForFunction(() => !!window.__tessera);
    expect(await activeTheme(page)).toBe(wanted);
    expect(await root(page).getAttribute('data-theme-mosaic')).toBe(wanted ? '' : null);
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForFunction(() => !window.__tessera);
  }
});
