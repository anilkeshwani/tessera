import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// The settings window follows the active theme: named accents, a live page preview, theme cards
// drawn from each theme's own tokens, skinned headings and colors by folder.

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
}

const open = async (page: Page, tab = 'appearance') => {
  await page.evaluate((t) => window.__tessera!.ui.openSettings(t), tab);
  await page.waitForSelector('.modal-settings .settings-content-body [data-accent-row]');
};

const useTheme = async (page: Page, key: string, waitForCss = true) => {
  await page.evaluate((k) => window.__tessera!.settings.set('appearance', 'themeName', k), key);
  if (waitForCss) await page.waitForFunction((k) => ((document.getElementById('tessera-theme')?.textContent ?? '').length > 100) === !!k, key);
};

const accentOf = (page: Page) => page.evaluate(() => window.__tessera!.settings.store.appearance.accent);
const rowLabel = (page: Page) => page.locator('[data-accent-row]').getAttribute('aria-label');

test.describe('settings follow the theme', () => {
  test('names every accent and applies the one picked by name', async ({ app: page }) => {
    await boot(page);
    await open(page);
    expect(await rowLabel(page)).toBe('Accent color');
    const names = await page.locator('[data-accent-row] button.swatch-item').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(names).toEqual(['Accent from theme', 'Accent Violet', 'Accent Blue', 'Accent Teal', 'Accent Green', 'Accent Amber', 'Accent Red', 'Accent Pink', 'Accent Slate']);
    await expect(page.getByRole('button', { name: 'Accent Blue' })).toHaveAttribute('title', 'Blue');
    await expect(page.getByRole('button', { name: 'Accent from theme' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Accent Blue' }).click();
    expect(await accentOf(page)).toBe('#2f6fde');
    await expect(page.getByRole('button', { name: 'Accent Blue' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Accent from theme' })).toHaveAttribute('aria-pressed', 'false');
    // The swatch shows the color the app takes, so it matches the sample's primary button.
    const swatch = await page.locator('[data-accent="#2f6fde"] .swatch').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await page.locator('.settings-page-chip').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(swatch);
    // Names stay out of sight in the stock look.
    await expect(page.locator('.swatch-name').first()).toBeHidden();
    await page.getByRole('button', { name: 'Accent from theme' }).click();
    expect(await accentOf(page)).toBe('');
  });

  test('a skin names its accents and its row, and shows the names', async ({ app: page }) => {
    await boot(page);
    const cases: [string, string, string[], string][] = [
      ['builtin:editorial', 'Ink', ['Plum', 'Oxblood', 'Viridian', 'Graphite', 'Ochre'], '#962c3a'],
      ['builtin:instrument', 'Signal color', ['Rose', 'Vermilion', 'Green', 'Sky', 'Violet'], '#ff6947'],
      ['builtin:mosaic', 'Accent glaze', ['Slate', 'Verdigris', 'Celadon', 'Ochre', 'Oxblood', 'Aubergine', 'Rose'], '#a2393f'],
    ];
    for (const [key, label, names, color] of cases) {
      await useTheme(page, key);
      await open(page);
      await expect.poll(() => rowLabel(page)).toBe(label);
      await expect(page.locator('.setting-row-name', { hasText: label })).toBeVisible();
      const offered = await page.locator('[data-accent-row] [data-accent]').evaluateAll((els) => els.map((e) => e.getAttribute('title')));
      expect(offered).toEqual(names);
      const pick = page.locator(`[data-accent="${color}"]`);
      await pick.click();
      expect(await accentOf(page)).toBe(color);
      await expect(pick).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: 'Accent from theme' }).click();
      await page.keyboard.press('Escape');
      await expect(page.locator('.modal-settings')).toHaveCount(0);
    }
    // A theme without presets falls back to the stock names and row label.
    await useTheme(page, 'builtin:flexoki');
    await open(page);
    await expect.poll(() => rowLabel(page)).toBe('Accent color');
    await expect(page.getByRole('button', { name: 'Accent Violet' })).toBeVisible();
  });

  test('editorial shows the color names, a serif heading, a deck line and ruled sections', async ({ app: page, isMobile }) => {
    test.skip(!!isMobile, 'the section list is its own screen on phones');
    await boot(page);
    await useTheme(page, 'builtin:editorial');
    await open(page);
    await expect(page.locator('.swatch-name', { hasText: 'Plum' })).toBeVisible();
    const title = page.locator('.settings-content-head h2');
    await expect.poll(() => title.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Newsreader');
    await expect(page.locator('.settings-content-deck')).toBeVisible();
    await expect(page.locator('.settings-content-deck')).toHaveText(/How the page is set/);
    expect(await page.locator('.settings-tab .setting-heading').first().evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('1px');
    expect(await page.locator('.settings-nav-icon').first().evaluate((el) => getComputedStyle(el).display)).toBe('none');
    await page.click('.settings-nav-item[data-tab="editor"]');
    await expect(page.locator('.settings-content-deck')).toHaveText(/How notes open/);
  });

  test('the stock look keeps its heading, icons and no deck line', async ({ app: page, isMobile }) => {
    test.skip(!!isMobile, 'the section list is its own screen on phones');
    await boot(page);
    await open(page);
    await expect(page.locator('.settings-content-deck')).toBeHidden();
    await expect(page.locator('.settings-nav-icon').first()).toBeVisible();
    expect(await page.locator('.settings-content-head h2').evaluate((el) => getComputedStyle(el).fontStyle)).toBe('normal');
  });

  test('instrument sets figures in its mono face and squares the controls', async ({ app: page, isMobile }) => {
    test.skip(!!isMobile, 'the section list is its own screen on phones');
    await boot(page);
    await useTheme(page, 'builtin:instrument');
    await open(page);
    await expect.poll(() => page.locator('.settings-tab .slider-value').first().evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Commit Mono');
    await expect(page.locator('.settings-nav-item.is-active')).toBeVisible();
    expect(await page.locator('.swatch').first().evaluate((el) => getComputedStyle(el).borderRadius)).toBe('0px');
  });
});

test.describe('page preview', () => {
  test('updates as text size, text font, accent and theme change', async ({ app: page }) => {
    await boot(page);
    await open(page);
    const body = page.locator('.settings-page-body p').first();
    const size = () => body.evaluate((el) => getComputedStyle(el).fontSize);
    const before = await size();
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'fontSize', 22));
    await expect.poll(size).toBe('22px');
    expect(before).not.toBe('22px');
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'textFont', 'Newsreader'));
    await expect.poll(() => body.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Newsreader');
    const chip = page.locator('.settings-page-chip');
    const bg = () => chip.evaluate((el) => getComputedStyle(el).backgroundColor);
    const stock = await bg();
    await page.getByRole('button', { name: 'Accent Green' }).click();
    await expect.poll(bg).not.toBe(stock);
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'textFont', ''));
    await useTheme(page, 'builtin:editorial');
    await expect(page.locator('.settings-page-margin')).toBeVisible();
    await expect.poll(() => page.locator('.settings-page-body h4').evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Newsreader');
  });

  test('follows a hovered theme and returns when the pointer leaves', async ({ app: page, isMobile }) => {
    test.skip(!!isMobile, 'hover preview needs a mouse');
    await boot(page);
    await open(page);
    const h4 = page.locator('.settings-page-body h4');
    const family = () => h4.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(await family()).not.toContain('Newsreader');
    const card = page.locator('[data-theme-key="builtin:editorial"]');
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await expect.poll(family).toContain('Newsreader');
    await page.locator('.settings-nav').hover();
    await expect.poll(family).not.toContain('Newsreader');
  });

  test('a theme can hide it with a token', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.fs.writeText('.tessera/themes/Bare.css', `/* ${'a theme that hides the sample page '.repeat(4)} */ :root, body{--settings-preview-display:none}`));
    await page.evaluate(() => window.__tessera!.commands.execute('themes:reload'));
    await open(page);
    await expect(page.getByTestId('appearance-preview')).toBeVisible();
    await useTheme(page, 'Bare', false);
    await expect(page.getByTestId('appearance-preview')).toBeHidden();
  });
});

test.describe('theme cards', () => {
  test('each card draws its own theme and its signature layout', async ({ app: page }) => {
    await boot(page);
    await open(page);
    const half = (key: string, mode = 'light') => page.locator(`[data-theme-key="${key}"] .cz-swatch-half[data-mode="${mode}"]`);
    const v = (key: string, name: string, mode = 'light') => half(key, mode).evaluate((el, n) => (el as HTMLElement).style.getPropertyValue(n), name);
    await expect.poll(() => v('builtin:editorial', '--sw-font')).toContain('Newsreader');
    await expect.poll(() => v('builtin:mosaic', '--sw-font')).toContain('Bricolage Grotesque');
    expect(await v('builtin:paper', '--sw-font')).toMatch(/serif/);
    expect(await v('', '--sw-font')).not.toContain('Newsreader');
    // Colors come from the theme's tokens: the default and Warm paper differ, light and dark differ.
    const surfaces = new Set([await v('', '--sw-surface'), await v('builtin:paper', '--sw-surface'), await v('builtin:editorial', '--sw-surface'), await v('builtin:paper', '--sw-surface', 'dark')]);
    expect(surfaces.size).toBe(4);
    // Each skin's card carries a schematic of its signature layout; the others carry none.
    const flags = (key: string) => page.locator(`[data-theme-key="${key}"] .cz-mini`).evaluate((el) => ['margin', 'band', 'dots', 'focus'].filter((f) => el.hasAttribute(`data-${f}`)));
    expect(await flags('builtin:editorial')).toEqual(['margin']);
    expect(await flags('builtin:instrument')).toEqual(['band', 'focus']);
    expect(await flags('builtin:mosaic')).toEqual(['dots']);
    expect(await flags('builtin:flexoki')).toEqual([]);
    expect(await flags('')).toEqual([]);
    await expect(page.locator('[data-theme-key="builtin:mosaic"] .cz-swatch-half[data-tiles]').first()).toBeVisible();
    await expect(page.locator('[data-theme-key="builtin:instrument"] .cz-swatch-half[data-tiles]')).toHaveCount(0);
    // The active theme's card is the default's while no theme is chosen.
    await expect(page.locator('[data-theme-key=""]')).toHaveClass(/is-active/);
  });

  test('a vault theme card uses sanitized tokens only and loads nothing from it', async ({ app: page }) => {
    await boot(page);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.evaluate(async () => {
      const fs = window.__tessera!.fs;
      await fs.writeText(
        '.tessera/themes/Harbor/theme.css',
        '.theme-light{--bg-primary:#102030;--tile-bg:#102030;--chrome-bg:#203040;--text-normal:url(https://evil.example/a.png);--accent:#ff8800;--font-heading:"Figtree", Evil Face}',
      );
      await fs.writeText('.tessera/themes/Harbor/manifest.json', JSON.stringify({ name: 'Harbor', tessera: { layout: { margin: 'notes' }, accents: [{ name: 'Kelp', color: '#2e7d32' }] } }));
      await window.__tessera!.commands.execute('themes:reload');
    });
    await open(page);
    const light = page.locator('[data-theme-key="Harbor"] .cz-swatch-half[data-mode="light"]');
    await expect(light).toHaveCount(1);
    const style = (n: string) => light.evaluate((el, name) => (el as HTMLElement).style.getPropertyValue(name), n);
    await expect.poll(() => style('--sw-surface')).toBe('#102030');
    expect(await style('--sw-chrome')).toBe('#203040');
    expect(await style('--sw-accent')).toBe('#ff8800');
    expect(await style('--sw-font')).toBe('"Figtree"');
    // The hostile text color fell back to the stock one.
    expect(await style('--sw-text')).toBe('#1f2024');
    await expect(page.locator('[data-theme-key="Harbor"] .cz-mini')).toHaveAttribute('data-margin', '');
    expect(requests.filter((u) => u.includes('evil.example'))).toEqual([]);
    // A vault theme's accents show once the theme is active.
    await useTheme(page, 'Harbor');
    await expect(page.locator('[data-accent="#2e7d32"]')).toHaveAttribute('title', 'Kelp');
  });
});

test.describe('colors by folder', () => {
  const FILES: Record<string, string> = {
    'Field logs/Low tide.md': '# Low tide\n',
    'Pools/Oxygen swings.md': '# Oxygen swings\n',
    'Methods/Calibration.md': '# Calibration\n',
  };

  test('lists top-level folders with their color and changes one', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async (f) => {
      for (const [p, t] of Object.entries(f)) await window.__tessera!.vault.create(p, t);
    }, FILES);
    await open(page);
    // Off in the stock look: no row.
    await expect(page.getByTestId('folder-colors')).toHaveCount(0);
    await useTheme(page, 'builtin:mosaic');
    const row = page.getByTestId('folder-colors');
    await row.scrollIntoViewIfNeeded();
    const names = await row.locator('.cz-folder-name').allTextContents();
    for (const folder of ['Field logs', 'Methods', 'Pools']) expect(names).toContain(folder);
    expect([...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))).toEqual(names);
    const select = row.getByLabel('Color of Pools');
    const before = await select.inputValue();
    expect(await row.locator('[data-folder="Pools"] .cz-folder-dot').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    const next = before === '5' ? '6' : '5';
    await select.focus();
    await select.selectOption(next);
    await expect(select).toHaveValue(next);
    expect(await page.evaluate(() => window.__tessera!.settings.data('folder-colors', {}))).toEqual({ Pools: Number(next) });
    // Reset returns the folder to its automatic color.
    const reset = row.locator('[data-folder="Pools"] .cz-folder-reset');
    await expect(reset).toBeEnabled();
    await expect(reset).toHaveAttribute('aria-label', 'Use an automatic color for Pools');
    await reset.click();
    expect(await page.evaluate(() => window.__tessera!.settings.data('folder-colors', {}))).toEqual({});
    await expect(reset).toBeDisabled();
    // Turning the option off removes the row again.
    await page.evaluate(() => window.__tessera!.settings.set('appearance', 'layout', { folderColor: 'off' }));
    await expect(page.getByTestId('folder-colors')).toHaveCount(0);
  });
});
