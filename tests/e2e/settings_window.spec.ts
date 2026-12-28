import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

test.use({ viewport: { width: 1440, height: 900 } });

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

const open = async (page: Page, tab?: string) => {
  await page.evaluate((t) => window.__tessera!.ui.openSettings(t), tab);
  await page.waitForSelector('.modal-settings .settings-content-body');
};

const preview = (page: Page) => page.evaluate(() => window.__tessera!.settings.themePreview());

test.describe('settings window', () => {
  test.beforeEach(({ isMobile }) => test.skip(isMobile, 'desktop layout'));

  test('Escape while hovering a theme clears the preview', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
    await open(page, 'appearance');
    const card = page.locator('[data-theme-key="builtin:github-dark-dimmed"]');
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await expect.poll(() => preview(page)).toBe('builtin:github-dark-dimmed');
    await expect(page.locator('html')).toHaveClass(/theme-dark/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-settings')).toHaveCount(0);
    expect(await preview(page)).toBeNull();
    await expect(page.locator('html')).toHaveClass(/theme-light/);
    await expect.poll(() => page.locator('style#tessera-theme').textContent()).toBe('');
  });

  test('closing with the close button while hovering a theme clears the preview', async ({ app: page }) => {
    await boot(page);
    await open(page, 'themes');
    const card = page.locator('[data-theme-key="builtin:flexoki"]');
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await expect.poll(() => preview(page)).toBe('builtin:flexoki');
    await page.locator('.settings-close').click();
    await expect(page.locator('.modal-settings')).toHaveCount(0);
    expect(await preview(page)).toBeNull();
  });

  test('leaving the picker restores the applied theme', async ({ app: page }) => {
    await boot(page);
    await open(page, 'themes');
    const card = page.locator('[data-theme-key="builtin:dusk"]');
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await expect.poll(() => preview(page)).toBe('builtin:dusk');
    await page.locator('.settings-nav').hover();
    await expect.poll(() => preview(page)).toBeNull();
  });

  test('the theme picker groups cards, marks the active one and keeps attribution visible', async ({ app: page }) => {
    await boot(page);
    await open(page, 'appearance');
    await expect(page.locator('.cz-family-title')).toContainText(['Tessera', 'Flexoki', 'GitHub', 'Catppuccin', 'Bearded Arc']);
    await expect(page.locator('[data-theme-key="builtin:github"] .cz-swatch-half')).toHaveCount(2);
    await expect(page.locator('[data-theme-key="builtin:github-dark-dimmed"] .cz-swatch-half')).toHaveCount(1);
    await expect(page.locator('[data-theme-key="builtin:bearded-arc"]')).toContainText('by BeardedBear (GPL-3.0)');
    await expect(page.locator('[data-theme-key=""]')).toHaveClass(/is-active/);
    await page.getByRole('button', { name: 'Use theme Flexoki' }).click();
    await expect(page.locator('[data-theme-key="builtin:flexoki"]')).toHaveClass(/is-active/);
    await expect(page.getByRole('button', { name: 'Use theme Flexoki' })).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('builtin:flexoki');
    // The preview of a theme and the applied theme are different things: hover another, the applied one stays.
    await page.locator('[data-theme-key="builtin:github"]').hover();
    await expect.poll(() => preview(page)).toBe('builtin:github');
    await page.mouse.move(5, 5);
    await expect.poll(() => preview(page)).toBeNull();
    expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('builtin:flexoki');
  });

  test('every tab renders without console errors', async ({ app: page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await boot(page);
    await open(page);
    await expect(page.locator('.settings-nav-item.is-active')).toHaveAttribute('data-tab', 'general');
    const ids = await page.locator('.settings-nav-item').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tab!));
    expect(ids).toEqual(expect.arrayContaining(['general', 'editor', 'files', 'appearance', 'hotkeys', 'features', 'snippets', 'plugins']));
    for (const id of ids) {
      await page.locator(`.settings-nav-item[data-tab="${id}"]`).click();
      await expect(page.locator('.settings-content-body .settings-tab').first()).toBeVisible();
      await expect(page.locator('.settings-content-body .settings-error')).toHaveCount(0);
      await expect(page.locator('.settings-nav-item.is-active')).toHaveAttribute('data-tab', id);
    }
    // Aliases open their host tab.
    await open(page, 'about');
    await expect(page.locator('.settings-nav-item.is-active')).toHaveAttribute('data-tab', 'general');
    await expect(page.locator('[data-anchor="about"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('nav groups tabs under section labels and the nav stays put while a pane scrolls', async ({ app: page }) => {
    await boot(page);
    await open(page, 'appearance');
    await expect(page.locator('.cz-card').first()).toBeVisible();
    await expect(page.locator('.settings-nav-label')).toHaveText(['Features', 'Plugins and sync']);
    await page.waitForTimeout(400); // the dialog finishes its entrance animation
    const before = await page.locator('.settings-nav').boundingBox();
    await page.locator('.settings-content-body').evaluate((el) => el.scrollTo({ top: 600 }));
    const after = await page.locator('.settings-nav').boundingBox();
    expect(after).toEqual(before);
    expect(await page.locator('.settings-content-body').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });

  test('search filters rows across tabs, groups them by tab and highlights matches', async ({ app: page }) => {
    await boot(page);
    await open(page, 'editor');
    await page.locator('.settings-search-input').fill('sticky');
    await expect(page.locator('.settings-result-group:not(.is-search-hidden)')).toHaveCount(1);
    await expect(page.locator('.settings-result-group:not(.is-search-hidden) .settings-result-title')).toHaveText('Files and links');
    await expect(page.locator('.settings-content-body .setting-row:visible')).toHaveCount(1);
    await expect(page.locator('.settings-content-body .setting-row:visible')).toContainText('Sticky folders');
    expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, { size: number }> }).highlights.get('settings-search')?.size ?? 0)).toBeGreaterThan(0);

    // A word that appears in several tabs lists every tab that has a match.
    await page.locator('.settings-search-input').fill('line');
    await expect.poll(() => page.locator('.settings-result-group:not(.is-search-hidden)').count()).toBeGreaterThan(1);

    await page.locator('.settings-search-input').fill('zzzzqq');
    await expect(page.locator('.settings-no-match')).toContainText('No settings match');
    // Escape clears the query first and leaves the dialog open.
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-settings')).toBeVisible();
    await expect(page.locator('.settings-search-input')).toHaveValue('');
    await expect(page.locator('.settings-nav-item.is-active')).toHaveAttribute('data-tab', 'editor');
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-settings')).toHaveCount(0);
  });

  test('a changed setting offers reset to default', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.settings.set('editor', 'tabSize', 6));
    await open(page, 'editor');
    const reset = page.getByRole('button', { name: 'Reset Tab size to default' });
    await expect(reset).toBeVisible();
    await expect(page.getByRole('button', { name: /^Reset .* to default$/ })).toHaveCount(1);
    await reset.click();
    expect(await page.evaluate(() => window.__tessera!.settings.store.editor.tabSize)).toBe(4);
    await expect(reset).toHaveCount(0);
    // Settings apply live: a toggle written through the UI reaches the store at once and offers a reset.
    await page.getByRole('switch', { name: 'Line numbers' }).click();
    expect(await page.evaluate(() => window.__tessera!.settings.store.editor.lineNumbers)).toBe(true);
    await page.getByRole('button', { name: 'Reset Line numbers to default' }).click();
    expect(await page.evaluate(() => window.__tessera!.settings.store.editor.lineNumbers)).toBe(false);
  });

  test('line height and font size apply live to the text tokens', async ({ app: page }) => {
    await boot(page);
    await open(page, 'appearance');
    await page.getByRole('slider', { name: 'Line height' }).fill('1.9');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line-height-text').trim())).toBe('1.9');
    await page.getByRole('button', { name: 'Reset Line height to default' }).click();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line-height-text').trim())).toBe('1.6');
    await page.getByRole('slider', { name: 'Font size' }).fill('20');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-size-text').trim())).toBe('20px');
  });
});

test.describe('start screen', () => {
  test.beforeEach(({ isMobile }) => test.skip(isMobile, 'desktop layout'));

  test('offers the actions, lists recent vaults and reopens one from the keyboard', async ({ app: page }) => {
    await page.goto(`${ORIGIN}/`);
    await page.waitForSelector('.start-panel', { timeout: 20_000 });
    await expect(page.locator('.start-title')).toHaveText('Tessera');
    await expect(page.getByRole('button', { name: 'Open demo vault' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create new vault' })).toBeVisible();
    await expect(page.locator('.start-recent')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open demo vault' }).click();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });

    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-panel');
    await expect(page.locator('.start-vault')).toHaveCount(1);
    await expect(page.locator('.start-vault .start-vault-meta')).not.toBeEmpty();
    await expect(page.locator('.start-vault .start-vault-when')).toContainText('Opened');
    await expect(page.locator('.start-vault')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
  });

  test('removes a vault from the recent list', async ({ app: page }) => {
    await page.goto(`${ORIGIN}/`);
    await page.waitForSelector('.start-panel', { timeout: 20_000 });
    await page.getByRole('button', { name: 'Open demo vault' }).click();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-vault');
    await page.locator('.start-vault').hover();
    await page.getByRole('button', { name: /^Remove .* from the list$/ }).click();
    await expect(page.locator('.start-vault')).toHaveCount(0);
    await expect(page.locator('.start-recent')).toHaveCount(0);
  });
});
