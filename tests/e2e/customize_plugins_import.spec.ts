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

const hasCommand = (page: Page, id: string) => page.evaluate((c) => !!window.__tessera!.commands.get(c), id);

async function openPlugins(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.ui.openSettings('plugins'));
  await page.waitForSelector('.cz-tab');
}

async function enablePlugins(page: Page): Promise<void> {
  await expect(page.locator('.cz-warning')).toContainText('full access');
  await page.getByRole('switch', { name: 'Enable plugins' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Enable plugins' }).click();
  await expect(page.locator('.cz-warning')).toHaveCount(0);
}

test.describe('plugins', () => {
  test('safe mode, then the Word goal sample installs, runs in the status bar and unloads cleanly', async ({ app: page, isMobile }) => {
    await boot(page);
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.create('Plugin note.md', '# Plugin note\n\none two three four five six seven\n');
    });
    await page.waitForTimeout(500);
    await openPlugins(page);

    // Install is allowed in safe mode, but nothing runs.
    await page.locator('[data-sample=word-goal]').getByRole('button', { name: 'Install' }).click();
    const item = page.locator('.cz-item[data-plugin-id=word-goal]');
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('data-status', 'disabled');
    await item.getByRole('switch').click();
    await expect(item).toHaveAttribute('data-status', 'disabled');
    expect(await hasCommand(page, 'word-goal:show')).toBe(false);

    await enablePlugins(page);
    await expect(item).toHaveAttribute('data-status', 'enabled');
    expect(await hasCommand(page, 'word-goal:show')).toBe(true);
    await page.keyboard.press('Escape');

    await page.evaluate(() => window.__tessera!.workspace.openFile('Plugin note.md'));
    // The phone layout has no status bar, so the item exists but is not rendered there.
    if (!isMobile) {
      const status = page.locator('.plug-status');
      await expect(status).toBeVisible();
      await expect(status).toContainText(/\d+ \/ 500 words/);
      await expect(status).toContainText(/\(\d+%\)/);
    }

    await openPlugins(page);
    await page.locator('.cz-item[data-plugin-id=word-goal]').getByRole('switch').click();
    await expect(page.locator('.cz-item[data-plugin-id=word-goal]')).toHaveAttribute('data-status', 'disabled');
    await expect(page.locator('.plug-status')).toHaveCount(0);
    expect(await hasCommand(page, 'word-goal:show')).toBe(false);
    expect(await page.evaluate(() => document.querySelectorAll('.settings-nav-item[data-tab="plugin-word-goal"]').length)).toBe(0);
  });

  test('the Kanban-lite sample renders a board block and stops after it is disabled', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.create('Board.md', '# Board\n\n```board\nTodo: write docs | fix bug\nDone: plan\n```\n');
    });
    await openPlugins(page);
    await enablePlugins(page);
    await page.locator('[data-sample=kanban-lite]').getByRole('button', { name: 'Install' }).click();
    const item = page.locator('.cz-item[data-plugin-id=kanban-lite]');
    await item.getByRole('switch').click();
    await expect(item).toHaveAttribute('data-status', 'enabled');
    await page.evaluate(() => window.__tessera!.workspace.openFile('Board.md', { state: { mode: 'reading' } }));
    await expect(page.locator('.md-reading .kl-col')).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator('.md-reading .kl-card')).toHaveCount(3);
    await item.getByRole('switch').click();
    await expect(item).toHaveAttribute('data-status', 'disabled');
    expect(await page.evaluate(() => [...document.querySelectorAll('style')].some((s) => s.textContent?.includes('.kl-board')))).toBe(false);
  });

  test('installs from picked files and shows a load error on that plugin without breaking others', async ({ app: page }) => {
    await boot(page);
    await openPlugins(page);
    await enablePlugins(page);
    const pick = (id: string, main: string) => page.getByTestId('plugin-file-input').setInputFiles([
      { name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ id, name: id, version: '1.0.0', minAppVersion: '0.1.0', description: 'test', author: 'me' })) },
      { name: 'main.js', mimeType: 'text/javascript', buffer: Buffer.from(main) },
    ]);
    await pick('broken-one', 'module.exports = { onload() { throw new Error("planned failure"); } };');
    await pick('fine-one', 'module.exports = { onload(api) { api.addCommand({ id: "ping", name: "Ping", run() { api.notice("pong"); } }); } };');
    for (const id of ['broken-one', 'fine-one']) await page.locator(`.cz-item[data-plugin-id=${id}]`).getByRole('switch').click();
    await expect(page.locator('.cz-item[data-plugin-id=broken-one]')).toHaveAttribute('data-status', 'error');
    await expect(page.locator('.cz-item[data-plugin-id=broken-one] .cz-error')).toContainText('planned failure');
    await expect(page.locator('.cz-item[data-plugin-id=fine-one]')).toHaveAttribute('data-status', 'enabled');
    expect(await hasCommand(page, 'fine-one:ping')).toBe(true);
    expect(await hasCommand(page, 'broken-one:ping')).toBe(false);
  });

  const PLUGIN_FILES = {
    '.tessera/plugins/persist/manifest.json': JSON.stringify({ id: 'persist', name: 'Persist', version: '1.0.0', minAppVersion: '0.1.0', description: '', author: '' }),
    '.tessera/plugins/persist/main.js': 'module.exports = { onload(api) { api.addCommand({ id: "here", name: "Here" }); } };',
  };
  const writeFiles = (page: Page, files: Record<string, string>) =>
    page.evaluate(async (f) => {
      for (const [p, t] of Object.entries(f)) await window.__tessera!.fs.writeText(p, t);
    }, files);

  test('approved plugins start again on this device, and a vault cannot enable plugins by itself', async ({ app: page }) => {
    await boot(page);
    await writeFiles(page, PLUGIN_FILES);
    await openPlugins(page);
    await page.getByRole('button', { name: 'Refresh list' }).click();
    await enablePlugins(page);
    const item = page.locator('.cz-item[data-plugin-id=persist]');
    await item.getByRole('switch').click();
    // First enable of files that were copied in asks for approval.
    await page.locator('.modal').getByRole('button', { name: 'Approve and enable' }).click();
    await expect(item).toHaveAttribute('data-status', 'enabled');
    await page.evaluate(() => window.__tessera!.settings.flush());
    await page.reload();
    await page.waitForFunction(() => !!window.__tessera?.commands.get('persist:here'), null, { timeout: 15_000 });

    // The settings file in the vault claims everything is enabled, but the device store decides.
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('tessera:plugin-trust:')) localStorage.removeItem(k);
      window.__tessera!.settings.setData('plugins', { enabled: true, plugins: ['persist'] });
    });
    await page.evaluate(() => window.__tessera!.settings.flush());
    await page.reload();
    await page.waitForSelector('.ws-root');
    await page.waitForTimeout(1500);
    expect(await hasCommand(page, 'persist:here')).toBe(false);
  });

  test('a plugin whose code changed after approval waits for review', async ({ app: page }) => {
    await boot(page);
    await writeFiles(page, PLUGIN_FILES);
    await openPlugins(page);
    await page.getByRole('button', { name: 'Refresh list' }).click();
    await enablePlugins(page);
    const item = page.locator('.cz-item[data-plugin-id=persist]');
    await item.getByRole('switch').click();
    await page.locator('.modal').getByRole('button', { name: 'Approve and enable' }).click();
    await expect(item).toHaveAttribute('data-status', 'enabled');
    await writeFiles(page, { '.tessera/plugins/persist/main.js': 'module.exports = { onload(api) { api.addCommand({ id: "here", name: "Changed" }); } };' });
    await item.getByRole('button', { name: 'Reload persist' }).click();
    await expect(item).toHaveAttribute('data-status', 'review');
    await expect(item).toContainText('Changed, needs review');
    expect(await hasCommand(page, 'persist:here')).toBe(false);
    await item.getByRole('button', { name: 'Approve and enable' }).click();
    await expect(page.locator('.modal').last()).toContainText('KB of code');
    await page.locator('.modal').last().getByRole('button', { name: 'Approve and enable' }).click();
    await expect(item).toHaveAttribute('data-status', 'enabled');
    expect(await page.evaluate(() => window.__tessera!.commands.get('persist:here')?.name)).toBe('Persist: Changed');
  });
});

test.describe('Obsidian import', () => {
  const FILES = {
    '.obsidian/app.json': JSON.stringify({ newLinkFormat: 'relative', useMarkdownLinks: true, attachmentFolderPath: './assets', strictLineBreaks: true, bogus: 1 }),
    '.obsidian/appearance.json': JSON.stringify({ theme: 'moonstone', accentColor: '#d0463c', baseFontSize: 18, cssTheme: 'Missing', enabledCssSnippets: ['wide'] }),
    '.obsidian/daily-notes.json': JSON.stringify({ format: 'YYYY-MM-DD dddd', folder: 'Journal' }),
    '.obsidian/templates.json': JSON.stringify({ folder: 'Templates' }),
    '.obsidian/hotkeys.json': JSON.stringify({ 'editor:toggle-bold': [{ modifiers: ['Mod', 'Shift'], key: 'B' }], 'weird:thing': [{ modifiers: [], key: 'F9' }] }),
    '.obsidian/bookmarks.json': JSON.stringify({ items: [{ type: 'file', path: 'Imported.md' }, { type: 'group', title: 'G', items: [{ type: 'folder', path: 'Projects' }] }] }),
    '.obsidian/snippets/wide.css': '.ws-root { --wide: 1; }',
  };

  test('the command applies settings, shows a summary and leaves .obsidian untouched', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async (f) => {
      for (const [p, t] of Object.entries(f)) await window.__tessera!.fs.writeText(p, t);
    }, FILES);
    const before = await page.evaluate(() => window.__tessera!.fs.readText('.obsidian/app.json'));
    await page.evaluate(() => window.__tessera!.commands.execute('obsidian-import:run'));
    const summary = page.getByTestId('obsidian-import-summary');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('Imported');
    await expect(summary).toContainText('2 bookmarks');
    await expect(summary).toContainText('Skipped');
    await expect(summary).toContainText('Missing');
    const s = await page.evaluate(() => {
      const st = window.__tessera!.settings.store;
      return { link: st.files.newLinkFormat, wiki: st.files.useWikilinks, att: [st.files.attachmentLocation, st.files.attachmentFolder], strict: st.editor.strictLineBreaks, theme: st.appearance.theme, accent: st.appearance.accent, size: st.appearance.fontSize, snippets: [...st.appearance.snippets], daily: [st.dailyNotes.format, st.dailyNotes.folder], tpl: st.templates.folder, bold: window.__tessera!.commands.keybindingsFor('editor:toggle-bold').map((b) => [b.key, b.source]) };
    });
    expect(s).toEqual({ link: 'relative', wiki: false, att: ['subfolder', 'assets'], strict: true, theme: 'light', accent: '#d0463c', size: 18, snippets: ['obsidian:wide'], daily: ['YYYY-MM-DD dddd', 'Journal'], tpl: 'Templates', bold: [[(await page.evaluate(() => window.__tessera!.commands.os)) === 'mac' ? 'shift+meta+b' : 'ctrl+shift+b', 'user']] });
    // The import lands in .tessera/keybindings.json, replacing the command's default keys.
    expect(await page.evaluate(() => window.__tessera!.fs.readText('.tessera/keybindings.json'))).toContain('"key": "mod+shift+b", "command": "editor:toggle-bold"');
    await expect(page.locator('style[data-snippet="obsidian:wide"]')).toHaveCount(1);
    const bookmarks = JSON.parse(await page.evaluate(() => window.__tessera!.fs.readText('.tessera/bookmarks.json')));
    expect(bookmarks.items.map((i: { type: string }) => i.type)).toEqual(['file', 'group']);
    expect(await page.evaluate(() => window.__tessera!.fs.readText('.obsidian/app.json'))).toBe(before);
  });

  test('asks once when .obsidian exists and remembers a decline', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async (f) => {
      for (const [p, t] of Object.entries(f)) await window.__tessera!.fs.writeText(p, t);
    }, FILES);
    await page.reload();
    await page.waitForSelector('.ws-root');
    const dialog = page.locator('.modal').filter({ hasText: 'Import Obsidian settings?' });
    await expect(dialog).toBeVisible({ timeout: 12_000 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.__tessera!.settings.data('obsidianImport', {} as { answered?: string }).answered)).toBe('declined');
    await page.evaluate(() => window.__tessera!.settings.flush());
    await page.reload();
    await page.waitForSelector('.ws-root');
    await page.waitForTimeout(4000);
    await expect(page.locator('.modal').filter({ hasText: 'Import Obsidian settings?' })).toHaveCount(0);
  });
});
