import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// These specs assume the lead registers `customizeFeatures` from src/features/customize in FEATURES.

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.waitForSelector('#tessera-theme', { state: 'attached' });
}

const write = (page: Page, files: Record<string, string>) =>
  page.evaluate(async (f) => {
    for (const [p, t] of Object.entries(f)) await window.__tessera!.fs.writeText(p, t);
  }, files);

const runCommand = (page: Page, id: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
const setSetting = (page: Page, group: string, key: string, value: unknown) =>
  page.evaluate(([g, k, v]) => (window.__tessera!.settings.set as (...a: unknown[]) => void)(g, k, v), [group, key, value] as const);
const scheme = (page: Page, s: 'light' | 'dark') => setSetting(page, 'appearance', 'theme', s);
const cssVar = (page: Page, name: string, el = 'body') =>
  page.evaluate(([n, sel]) => getComputedStyle(document.querySelector(sel)!).getPropertyValue(n).trim(), [name, el] as const);
const bg = (page: Page, sel: string) => page.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, sel);

test.describe('themes', () => {
  test('a built-in theme changes computed colors in both schemes and is saved in settings', async ({ app: page }) => {
    await boot(page);
    for (const s of ['light', 'dark'] as const) {
      await scheme(page, s);
      await page.waitForTimeout(60);
      const before = await bg(page, 'body');
      const textBefore = await cssVar(page, '--text-normal');
      await setSetting(page, 'appearance', 'themeName', 'builtin:contrast');
      await expect.poll(() => cssVar(page, '--text-normal')).not.toBe(textBefore);
      expect(await bg(page, 'body')).not.toBe(before);
      expect(await page.locator('style#tessera-theme').textContent()).toContain('--border-strong');
      // Pure black or white surface in the high-contrast theme.
      expect(await cssVar(page, '--bg-primary')).toBe(s === 'light' ? '#ffffff' : '#000000');
      await setSetting(page, 'appearance', 'themeName', '');
      await expect.poll(() => bg(page, 'body')).toBe(before);
    }
    await setSetting(page, 'appearance', 'themeName', 'builtin:paper');
    await expect.poll(() => page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('builtin:paper');
    await page.evaluate(() => window.__tessera!.settings.flush());
    expect(JSON.parse(await page.evaluate(() => window.__tessera!.fs.readText('.tessera/settings.json'))).appearance.themeName).toBe('builtin:paper');
  });

  test('theme and snippets sit after every stylesheet in document order', async ({ app: page }) => {
    await boot(page);
    const lastIsOurs = await page.evaluate(() => {
      const root = document.getElementById('tessera-custom-css')!;
      const sheets = [...document.querySelectorAll('style, link[rel=stylesheet]')];
      return root.contains(sheets[sheets.length - 1]) && root.compareDocumentPosition(document.head) === Node.DOCUMENT_POSITION_PRECEDING;
    });
    expect(lastIsOurs).toBe(true);
  });

  test('lists vault and Obsidian themes, previews on hover and applies on choose', async ({ app: page, isMobile }) => {
    await boot(page);
    await write(page, {
      '.tessera/themes/Ocean/theme.css': '.theme-light, .theme-dark { --bg-primary: rgb(10, 20, 30); }',
      '.tessera/themes/Ocean/manifest.json': JSON.stringify({ name: 'Ocean atlas', version: '2.0.0', author: 'Ada' }),
      '.tessera/themes/Flat.css': '.theme-light, .theme-dark { --bg-primary: rgb(40, 50, 60); }',
      '.obsidian/themes/Minimal/theme.css': '.theme-light, .theme-dark { --background-primary: rgb(70, 80, 90); }',
    });
    await runCommand(page, 'themes:reload');
    await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
    const row = (key: string) => page.locator(`.cz-item[data-theme-key="${key}"]`);
    await expect(row('Ocean')).toContainText('Vault theme');
    await expect(row('Ocean')).toContainText('by Ada');
    await expect(row('Ocean')).toContainText('Ocean atlas');
    await expect(row('Flat')).toBeVisible();
    await expect(row('obsidian:Minimal')).toContainText('From Obsidian config');
    await expect(row('builtin:dusk')).toContainText('Soft dusk');

    if (!isMobile) {
      await row('Ocean').hover();
      await expect.poll(() => page.locator('style#tessera-theme').textContent()).toContain('rgb(10, 20, 30)');
      expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('');
      await page.mouse.move(5, 5);
      await expect.poll(() => page.locator('style#tessera-theme').textContent()).toBe('');
    }
    await row('Ocean').getByRole('button', { name: 'Use theme Ocean atlas' }).click();
    await expect(row('Ocean')).toContainText('In use');
    await expect.poll(() => page.locator('style#tessera-theme').textContent()).toContain('rgb(10, 20, 30)');
    expect(await cssVar(page, '--bg-primary')).toBe('rgb(10, 20, 30)');
  });

  test('re-reads a changed theme file on the reload command', async ({ app: page }) => {
    await boot(page);
    await write(page, { '.tessera/themes/Live.css': '.theme-light, .theme-dark { --bg-primary: rgb(1, 1, 1); }' });
    await runCommand(page, 'themes:reload');
    await setSetting(page, 'appearance', 'themeName', 'Live');
    await expect.poll(() => cssVar(page, '--bg-primary')).toBe('rgb(1, 1, 1)');
    await write(page, { '.tessera/themes/Live.css': '.theme-light, .theme-dark { --bg-primary: rgb(2, 2, 2); }' });
    await runCommand(page, 'themes:reload');
    await expect.poll(() => cssVar(page, '--bg-primary')).toBe('rgb(2, 2, 2)');
  });

  test('strips remote @import rules and warns', async ({ app: page }) => {
    await boot(page);
    await write(page, { '.tessera/themes/Remote.css': '@import url("https://fonts.example.com/x.css");\n.theme-light, .theme-dark { --bg-primary: rgb(9, 9, 9); }' });
    await runCommand(page, 'themes:reload');
    await setSetting(page, 'appearance', 'themeName', 'Remote');
    await expect.poll(() => cssVar(page, '--bg-primary')).toBe('rgb(9, 9, 9)');
    const css = (await page.locator('style#tessera-theme').textContent()) ?? '';
    expect(css).not.toMatch(/@import\s+url/);
    await expect(page.locator('.notice, .toast, [role=status]').filter({ hasText: 'remote or external' }).first()).toBeVisible();
  });

  test('maps Obsidian variable names onto Tessera tokens in both directions', async ({ app: page }) => {
    await boot(page);
    await scheme(page, 'dark');
    // Forward: the Obsidian name follows the Tessera token.
    expect(await cssVar(page, '--background-primary')).toBe(await cssVar(page, '--bg-primary'));
    expect(await cssVar(page, '--interactive-accent')).toBe(await cssVar(page, '--accent'));
    expect(await cssVar(page, '--font-text-size')).toBe(await cssVar(page, '--font-size-text'));
    expect(await cssVar(page, '--size-4-2')).toBe('8px');
    // Reverse: a theme written against Obsidian names drives the Tessera tokens and the app colors.
    await write(page, {
      '.obsidian/themes/Neon/theme.css': '.theme-dark { --background-primary: rgb(11, 22, 33); --background-secondary: rgb(44, 55, 66); --text-normal: rgb(250, 240, 230); --interactive-accent: rgb(200, 0, 200); }',
    });
    await runCommand(page, 'themes:reload');
    await setSetting(page, 'appearance', 'themeName', 'obsidian:Neon');
    await expect.poll(() => cssVar(page, '--bg-primary')).toBe('rgb(11, 22, 33)');
    expect(await cssVar(page, '--bg-secondary')).toBe('rgb(44, 55, 66)');
    expect(await cssVar(page, '--accent')).toBe('rgb(200, 0, 200)');
    expect(await bg(page, 'body')).toBe('rgb(44, 55, 66)'); // the app chrome follows --background-secondary
    expect(await cssVar(page, '--background-primary')).toBe('rgb(11, 22, 33)');
  });

  test('mirrors the theme class onto body for body.theme-dark selectors', async ({ app: page }) => {
    await boot(page);
    await scheme(page, 'dark');
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('theme-dark'))).toBe(true);
    await scheme(page, 'light');
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('theme-light') && !document.body.classList.contains('theme-dark'))).toBe(true);
  });
});

test.describe('snippets', () => {
  const NOTE = '# Title\n\n```js\nconsole.log(1)\n```\n';

  test('toggle on and off, load after the theme, in a stable order', async ({ app: page }) => {
    await boot(page);
    await write(page, {
      '.tessera/snippets/b-second.css': '.ws-root { --probe: second; outline: 3px solid rgb(1, 2, 3); }',
      '.tessera/snippets/a-first.css': '.ws-root { --probe: first; }',
      '.obsidian/snippets/from-obsidian.css': '.ws-root { --obs: yes; }',
    });
    await runCommand(page, 'snippets:reload');
    await page.evaluate(() => window.__tessera!.ui.openSettings('snippets'));
    const row = (key: string) => page.locator(`.cz-item[data-snippet-key="${key}"]`);
    await expect(row('b-second')).toBeVisible();
    await expect(row('obsidian:from-obsidian')).toContainText('From Obsidian config');
    expect(await page.locator('style[data-snippet]').count()).toBe(0);

    await row('b-second').getByRole('switch').click();
    await row('a-first').getByRole('switch').click();
    await row('obsidian:from-obsidian').getByRole('switch').click();
    await expect(page.locator('style[data-snippet]')).toHaveCount(3);
    expect(await page.evaluate(() => [...document.querySelectorAll('style[data-snippet]')].map((e) => (e as HTMLElement).dataset.snippet))).toEqual(['a-first', 'b-second', 'obsidian:from-obsidian']);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ws-root')!).outlineColor)).toBe('rgb(1, 2, 3)');
    expect(await cssVar(page, '--probe', '.ws-root')).toBe('second');
    // The theme style comes before every snippet.
    expect(await page.evaluate(() => document.getElementById('tessera-theme')!.compareDocumentPosition(document.querySelector('style[data-snippet]')!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.snippets)).toEqual(['b-second', 'a-first', 'obsidian:from-obsidian']);

    await row('b-second').getByRole('switch').click();
    await expect(page.locator('style[data-snippet="b-second"]')).toHaveCount(0);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.ws-root')!).outlineStyle)).not.toBe('solid');
  });

  test('a snippet overrides rendered Markdown styles that load in a lazy chunk', async ({ app: page }) => {
    await boot(page);
    await write(page, { '.tessera/snippets/lang.css': '.md-code-lang { color: rgb(1, 2, 3); }' });
    await page.evaluate(async (n) => {
      const app = window.__tessera!;
      await app.vault.create('Snippet note.md', n);
    }, NOTE);
    await runCommand(page, 'snippets:reload');
    await setSetting(page, 'appearance', 'snippets', ['lang']);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Snippet note.md', { state: { mode: 'reading' } }));
    await page.waitForSelector('.md-code-lang', { timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.md-code-lang')!).color)).toBe('rgb(1, 2, 3)');
  });

  test('new snippet creates a commented template and enables it', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.ui.openSettings('snippets'));
    await page.getByRole('button', { name: 'New snippet' }).click();
    await page.locator('.dialog-input').fill('mine');
    await page.locator('.modal button[type=submit]').click();
    await expect(page.locator('.cz-item[data-snippet-key="mine"]')).toBeVisible();
    const text = await page.evaluate(() => window.__tessera!.fs.readText('.tessera/snippets/mine.css'));
    expect(text.startsWith('/* mine')).toBe(true);
    expect(text).toContain('Settings, CSS snippets');
    await expect(page.locator('style[data-snippet="mine"]')).toHaveCount(1);
  });
});
