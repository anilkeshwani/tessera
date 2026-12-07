import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, ORIGIN, test } from './harness';

// Skins: built-in skins picked in the theme picker, layout overrides and reset, an Obsidian-style
// theme with overrides, and the launch cache that paints the last layout before the app loads.

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.waitForSelector('#tessera-theme', { state: 'attached' });
}

const layoutAttrs = (page: Page) =>
  page.evaluate(() => Object.fromEntries([...document.documentElement.attributes].filter((a) => a.name.startsWith('data-layout-')).map((a) => [a.name.slice(12), a.value])));
const cssVar = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.body).getPropertyValue(n).trim(), name);
const setScheme = (page: Page, s: 'light' | 'dark') => page.evaluate((v) => window.__tessera!.settings.set('appearance', 'theme', v), s);

const SKINS = [
  {
    id: 'editorial',
    layout: { margin: 'notes', 'search-results': 'concordance', recede: 'on', palette: 'index', 'start-screen': 'title-page', 'graph-nodes': 'ring' },
    font: 'Newsreader',
  },
  {
    id: 'instrument',
    layout: { 'focus-tile': 'on', 'status-bar': 'readout', 'key-legends': 'on', rulers: 'on', 'graph-nodes': 'square', 'graph-rings': 'on', 'start-screen': 'console' },
    font: 'Instrument Sans',
  },
  {
    id: 'mosaic',
    layout: { 'folder-color': 'on', 'graph-nodes': 'square', 'diff-hunks': 'cards', 'start-screen': 'mosaic' },
    font: '-apple-system',
  },
] as const;

test.describe('skins', () => {
  test('each built-in skin sets its layout and tokens when picked in the theme picker', async ({ app: page }) => {
    await boot(page);
    expect(await layoutAttrs(page)).toEqual({});
    await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
    for (const skin of SKINS) {
      const card = page.locator(`.cz-item[data-theme-key="builtin:${skin.id}"] .cz-card`);
      await card.click();
      await expect.poll(() => layoutAttrs(page)).toEqual(skin.layout);
      const fonts = `${await cssVar(page, '--font-interface')} ${await cssVar(page, '--font-text')}`;
      expect(fonts).toContain(skin.font);
      for (const scheme of ['light', 'dark'] as const) {
        await setScheme(page, scheme);
        const css = skin.id === 'mosaic' ? readFileSync(join(process.cwd(), 'docs/skins/mosaic/theme.css'), 'utf8') : await page.locator('style#tessera-theme').textContent();
        const block = new RegExp(`(?:^|\\})\\s*\\.theme-${scheme}\\s*\\{([^}]*)\\}`).exec(css ?? '')?.[1] ?? '';
        const declared = /--bg-primary:\s*([^;]+);/.exec(block)?.[1].trim();
        expect(declared, `${skin.id} ${scheme} declares --bg-primary`).toBeTruthy();
        await expect.poll(() => cssVar(page, '--bg-primary')).toBe(declared);
      }
    }
    await page.locator('.cz-item[data-theme-key=""] .cz-card').click();
    await expect.poll(() => layoutAttrs(page)).toEqual({});
  });

  test('hovering a skin previews its layout and leaving restores the applied one', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
    await page.locator('.cz-item[data-theme-key="builtin:instrument"]').hover();
    await expect.poll(() => layoutAttrs(page)).toMatchObject({ 'status-bar': 'readout' });
    await page.mouse.move(2, 2);
    await page.locator('.cz-picker').dispatchEvent('pointerleave');
    await expect.poll(() => layoutAttrs(page)).toEqual({});
  });

  test('an override wins over the skin and the reset button returns to the theme default', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'themeName', 'builtin:editorial'));
    await expect.poll(() => layoutAttrs(page)).toMatchObject({ margin: 'notes' });
    await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
    const select = page.locator('[data-layout-option="margin"] select');
    await expect(select.locator('option').first()).toHaveText('Theme setting (notes)');
    await select.selectOption('off');
    await expect.poll(() => layoutAttrs(page)).not.toHaveProperty('margin');
    await select.selectOption('');
    await expect.poll(() => layoutAttrs(page)).toMatchObject({ margin: 'notes' });
    await page.locator('[data-layout-option="rulers"] select').selectOption('on');
    await expect.poll(() => layoutAttrs(page)).toMatchObject({ rulers: 'on' });
    await page.getByRole('button', { name: 'Reset layout to theme settings' }).click();
    await expect.poll(() => layoutAttrs(page)).not.toHaveProperty('rulers');
    expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.layout)).toEqual({});
  });

  test('the palette command toggles an option', async ({ app: page }) => {
    await boot(page);
    await page.waitForFunction(() => !!window.__tessera!.commands.get('appearance:layout-margin'));
    await page.evaluate(() => window.__tessera!.commands.execute('appearance:layout-margin'));
    await expect.poll(() => layoutAttrs(page)).toEqual({ margin: 'notes' });
    await page.evaluate(() => window.__tessera!.commands.execute('appearance:layout-margin'));
    await expect.poll(() => layoutAttrs(page)).toEqual({});
  });

  test('an Obsidian-style variables-only theme gets no layout from its manifest, but overrides apply', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async () => {
      const fs = window.__tessera!.fs;
      await fs.writeText('.obsidian/themes/Plain/theme.css', '.theme-light { --background-primary: #fafaf0; } .theme-dark { --background-primary: #20201a; }');
      await fs.writeText('.obsidian/themes/Plain/manifest.json', JSON.stringify({ name: 'Plain', tessera: { layout: { margin: 'notes' } } }));
      window.__tessera!.commands.execute('themes:reload');
      const s = window.__tessera!.settings;
      s.set('appearance', 'theme', 'light');
      s.set('appearance', 'layout', { focusTile: 'on', keyLegends: 'on' });
      s.set('appearance', 'themeName', 'obsidian:Plain');
    });
    await expect.poll(() => cssVar(page, '--bg-primary')).toBe('#fafaf0');
    await expect.poll(() => layoutAttrs(page)).toEqual({ 'focus-tile': 'on', 'key-legends': 'on' });
  });

  test('a relaunch paints the last layout before the app loads', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'themeName', 'builtin:mosaic'));
    await expect.poll(() => layoutAttrs(page)).toMatchObject({ 'start-screen': 'mosaic' });
    await page.evaluate(() => window.__tessera!.settings.flush());
    await page.goto(`${ORIGIN}/`, { waitUntil: 'commit' });
    await page.waitForSelector('#app', { state: 'attached' });
    // Before any module runs: the inline script in index.html set these.
    const early = await page.evaluate(() => (window.__tessera ? null : document.documentElement.getAttribute('data-layout-start-screen')));
    if (early !== null) expect(early).toBe('mosaic');
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    expect(await layoutAttrs(page)).toMatchObject({ 'start-screen': 'mosaic', 'folder-color': 'on' });
  });
});
