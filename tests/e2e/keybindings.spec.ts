import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './harness';
import { activeFile, boot, mod, seed } from './qa_helpers';

// The keybinding engine end to end: chords, `when` contexts, the shortcut editor (record,
// conflicts, reset, presets), keybindings.json persistence and plain typing.

const SHOTS = join(process.cwd(), '.cache', 'keys-shots');

const fileText = (page: Page) => page.evaluate(async () => {
  const fs = window.__tessera!.fs;
  return (await fs.stat('.tessera/keybindings.json')) ? fs.readText('.tessera/keybindings.json') : '';
});

async function openNote(page: Page, path: string, text: string): Promise<void> {
  await seed(page, { [path]: text });
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'source' } }), path);
  await page.locator('.ws-leaf:visible .cm-content').first().click();
}

/** Focus outside any editor or input, so only global bindings apply. */
const focusChrome = (page: Page) => page.locator('.ws-status').click({ position: { x: 2, y: 2 } });

const editorText = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue() ?? '');

test.describe('keybindings', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop keyboard only');

  test('Cmd+O and Cmd+P open notes and Cmd+K Cmd+O opens the vault picker', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await openNote(page, 'Birch.md', '# Birch');
    await seed(page, { 'Juniper.md': '# Juniper' });
    const query = page.getByPlaceholder('Find or create a note...');
    await page.keyboard.press(`${m}+o`);
    await expect(query).toBeFocused();
    await query.fill('Juniper');
    await expect(page.locator('.suggest-item').first()).toContainText('Juniper');
    await page.keyboard.press('Enter');
    await expect.poll(() => activeFile(page)).toBe('Juniper.md');

    await page.keyboard.press(`${m}+p`);
    await expect(query).toBeFocused();
    await page.keyboard.press('Escape');

    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-search-input').fill('Open quick switcher');
    const keys = page.locator('.kb-row[data-command="switcher:open"] .kc-chord');
    await expect(keys).toHaveCount(2);
    await expect(keys.nth(0)).toContainText('O');
    await expect(keys.nth(1)).toContainText('P');

    await page.evaluate(() => window.__tessera!.commands.execute('app:print-keyboard-cheat-sheet'));
    const cheat = page.locator('.kb-cheat-item');
    await expect(cheat.filter({ hasText: 'Open quick switcher' }).locator('.kc-chord')).toContainText('O');
    const vaultChord = cheat.filter({ hasText: 'Switch vault' }).locator('.kc-chord');
    await expect(vaultChord).toHaveText([/K/, /O/]);

    await focusChrome(page);
    await page.keyboard.press(`${m}+k`);
    await expect(page.locator('.kb-chord-status')).toBeVisible();
    await page.keyboard.press(`${m}+o`);
    await expect(page.locator('.start-vault').first()).toBeFocused();
    await expect(query).toHaveCount(0);
  });

  test('a two-step chord opens the shortcut editor and shows a status hint', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await focusChrome(page);
    await page.keyboard.press(`${m}+k`);
    await expect(page.locator('.kb-chord-status')).toContainText('Waiting for the second key');
    await page.keyboard.press(`${m}+s`);
    await expect(page.locator('.kb-chord-status')).toHaveCount(0);
    await expect(page.locator('.kb-table-view')).toBeVisible();
    // Escape cancels a pending chord, and a chord that matches nothing says so.
    await focusChrome(page);
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press('Escape');
    await expect(page.locator('.kb-chord-status')).toHaveCount(0);
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press('q');
    await expect(page.locator('.kb-chord-status.is-failed')).toContainText('is not a command');
    // Cmd+K Z toggles zen mode, with a plain second key.
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press('z');
    await expect(page.locator('body')).toHaveClass(/is-zen/);
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press('z');
    await expect(page.locator('body')).not.toHaveClass(/is-zen/);
  });

  test('the second step of a chord works inside the editor and does not type', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await openNote(page, 'Chord.md', 'one\ntwo');
    await page.keyboard.press(`${m}+End`);
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press(`${m}+s`);
    await expect(page.locator('.kb-table-view')).toBeVisible();
    expect(await page.evaluate(() => window.__tessera!.vault.read('Chord.md'))).toBe('one\ntwo');
  });

  test('Cmd+B is bold in the editor and toggles the sidebar elsewhere', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await openNote(page, 'Bold.md', 'word');
    await page.keyboard.press(`${m}+a`);
    const sidebarOpen = () => page.evaluate(() => window.__tessera!.workspace.sidebarOpen('left'));
    const before = await sidebarOpen();
    await page.keyboard.press(`${m}+b`);
    await expect.poll(() => editorText(page)).toBe('**word**');
    expect(await sidebarOpen()).toBe(before);
    await focusChrome(page);
    await page.keyboard.press(`${m}+b`);
    await expect.poll(sidebarOpen).toBe(!before);
    // The chord toggles it from inside the editor too.
    await page.locator('.ws-leaf:visible .cm-content').first().click();
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press(`${m}+b`);
    await expect.poll(sidebarOpen).toBe(before);
    expect(await editorText(page)).toBe('**word**');
  });

  test('editor actions are commands: move line, delete line, select next occurrence', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await openNote(page, 'Lines.md', 'alpha\nbeta\nalpha');
    await page.keyboard.press(`${m}+Home`);
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => editorText(page)).toBe('beta\nalpha\nalpha');
    await page.keyboard.press(`${m}+Shift+k`);
    await expect.poll(() => editorText(page)).toBe('beta\nalpha');
    await page.keyboard.press(`${m}+End`);
    await page.keyboard.press(`${m}+Enter`);
    await page.keyboard.type('gamma');
    await expect.poll(() => editorText(page)).toBe('beta\nalpha\ngamma');
    await page.keyboard.press('Enter');
    await page.keyboard.type('alpha');
    await page.keyboard.press(`${m}+Home`);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(`${m}+d`);
    await page.keyboard.press(`${m}+d`);
    const ranges = () => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.cm.state.selection.ranges.map((r) => [r.from, r.to]));
    await expect.poll(ranges).toEqual([[5, 10], [17, 22]]);
  });

  test('rebinding in the editor saves keybindings.json and applies at once', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-search-input').fill('Toggle light and dark theme');
    const row = page.locator('.kb-row[data-command="theme:toggle"]').first();
    // Recording Cmd+W must not close the tab: keys go to the recorder only.
    await row.dblclick();
    await expect(page.locator('.kb-recorder')).toBeVisible();
    const tabs = await page.locator('.ws-tab').count();
    await page.keyboard.press(`${m}+w`);
    await expect(page.locator('.kb-recorder-keys .kc-chord')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.kb-recorder')).toHaveCount(0);
    await expect(page.locator('.ws-tab')).toHaveCount(tabs);
    await row.dblclick();
    await page.keyboard.press(`${m}+Shift+y`);
    await expect(page.locator('.kb-recorder-keys .kc-chord')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('.kb-recorder')).toHaveCount(0);
    await expect.poll(() => fileText(page)).toContain('"key": "mod+shift+y", "command": "theme:toggle"');
    expect(await fileText(page)).toContain('"command": "-theme:toggle"');
    await expect(row.locator('.kb-source-tag')).toHaveText('User');
    const dark = () => page.evaluate(() => document.documentElement.classList.contains('theme-dark'));
    const wasDark = await dark();
    await focusChrome(page);
    await page.keyboard.press(`${m}+Shift+y`);
    await expect.poll(dark).toBe(!wasDark);
    // The old chord is gone.
    await page.keyboard.press(`${m}+k`);
    await page.keyboard.press(`${m}+t`);
    await expect(page.locator('.kb-chord-status.is-failed')).toBeVisible();

    // An edit made outside the app is picked up when the window regains focus.
    await page.evaluate(() => window.__tessera!.fs.writeText('.tessera/keybindings.json', '// edited elsewhere\n[ { "key": "mod+shift+u", "command": "theme:toggle" }, ]'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => page.evaluate(() => window.__tessera!.commands.keybindingsFor('theme:toggle').map((b) => b.source).join(','))).toBe('default,user');

    // A broken file keeps the last good rules and is reported.
    await page.evaluate(() => window.__tessera!.fs.writeText('.tessera/keybindings.json', '[ { "key": "mod+shift+u" "command": "x" } ]'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('.kb-banner')).toContainText('does not parse');
    expect(await page.evaluate(() => window.__tessera!.commands.keybindingsFor('theme:toggle').length)).toBe(2);
    await page.locator('.kb-banner').click();
    await expect(page.locator('.kb-json-issues')).toBeVisible();
  });

  test('the recorder warns about conflicts and Replace removes the other binding', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-search-input').fill('Toggle light and dark theme');
    await page.locator('.kb-row[data-command="theme:toggle"]').first().dblclick();
    await page.keyboard.press(`${m}+Shift+p`);
    await expect(page.locator('.kb-recorder-warn')).toContainText('Open command palette');
    await page.locator('.kb-recorder button', { hasText: 'Replace' }).click();
    await expect.poll(() => fileText(page)).toContain('"command": "-command-palette:open"');
    const keys = await page.evaluate(() => window.__tessera!.commands.keybindingsFor('command-palette:open').map((b) => b.key));
    expect(keys).toEqual(['f1']);
    // The conflict filter is empty again because Replace removed the clash.
    await page.locator('.kb-search-input').fill('');
    await page.locator('.kb-filter', { hasText: 'Conflicts' }).click();
    await expect(page.locator('.kb-empty')).toBeVisible();
  });

  test('Keep both leaves a conflict that the filter shows', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-search-input').fill('Toggle light and dark theme');
    await page.locator('.kb-row[data-command="theme:toggle"]').first().click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Add another keybinding' }).click();
    await page.keyboard.press(`${m}+n`);
    await expect(page.locator('.kb-recorder-warn')).toContainText('Create new note');
    await page.locator('.kb-recorder button', { hasText: 'Keep both' }).click();
    await page.locator('.kb-search-input').fill('');
    await page.locator('.kb-filter', { hasText: 'Conflicts' }).click();
    await expect(page.locator('.kb-row[data-command="theme:toggle"].is-conflict')).toHaveCount(1);
    await expect(page.locator('.kb-row[data-command="app:new-note"].is-conflict')).toHaveCount(1);
  });

  test('reset keybinding and reset all', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async () => {
      const c = window.__tessera!.commands;
      await c.updateUserRules(() => [{ key: 'mod+shift+y', command: 'theme:toggle' }, { key: 'mod+shift+u', command: 'workspace:new-tab' }]);
      await c.execute('app:open-hotkeys');
    });
    await page.locator('.kb-search-input').fill('Toggle light and dark theme');
    await page.locator('.kb-row[data-command="theme:toggle"]').first().click({ button: 'right' });
    await page.locator('.menu-item', { hasText: 'Reset keybinding' }).click();
    await expect.poll(() => fileText(page)).not.toContain('theme:toggle');
    expect(await fileText(page)).toContain('workspace:new-tab');
    await page.locator('.kb-actions button', { hasText: 'Reset all' }).click();
    await page.locator('.modal button', { hasText: 'Reset all' }).click();
    await expect.poll(() => fileText(page)).not.toContain('workspace:new-tab');
    expect(await page.evaluate(() => window.__tessera!.commands.userRules().length)).toBe(0);
    expect(await page.evaluate(() => window.__tessera!.fs.readText('.tessera/keybindings.backup.json'))).toContain('workspace:new-tab');
  });

  test('the Obsidian preset uses Cmd+P for commands, Cmd+O for notes and Cmd+K for links', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    await page.locator('.kb-preset select').selectOption('obsidian');
    await expect.poll(() => page.evaluate(() => window.__tessera!.settings.store.keymapPreset)).toBe('obsidian');
    await focusChrome(page);
    await page.keyboard.press(`${m}+p`);
    await expect(page.locator('.suggest-input')).toHaveAttribute('placeholder', 'Type a command...');
    await page.keyboard.press('Escape');
    await focusChrome(page);
    await page.keyboard.press(`${m}+o`);
    await expect(page.locator('.suggest-input')).toHaveAttribute('placeholder', 'Find or create a note...');
    await page.keyboard.press('Escape');
    await openNote(page, 'Link.md', 'site');
    await page.keyboard.press(`${m}+a`);
    await page.keyboard.press(`${m}+k`);
    await expect.poll(() => editorText(page)).toMatch(/^\[site\]\(.*\)$/);
    // Back to the default keymap.
    await page.evaluate(() => window.__tessera!.settings.set('keymapPreset', 'tessera'));
    await focusChrome(page);
    await page.keyboard.press(`${m}+Shift+p`);
    await expect(page.locator('.suggest-input')).toHaveAttribute('placeholder', 'Type a command...');
  });

  test('plain typing inserts every printable key in the editor and in inputs', async ({ app: page }) => {
    await boot(page);
    await openNote(page, 'Typing.md', '');
    const printable = 'abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 `-=[]\\;\',./ ~!@#$%^&*()_+{}|:"<>?';
    await page.evaluate(() => window.__tessera!.settings.set('editor', 'autoPairBrackets', false));
    await page.evaluate(() => window.__tessera!.settings.set('editor', 'autoPairMarkdown', false));
    await page.keyboard.type(printable);
    await expect.poll(() => editorText(page)).toBe(printable);
    await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
    const input = page.locator('.kb-search-input');
    await input.click();
    await page.keyboard.type(printable);
    await expect(input).toHaveValue(printable);
  });

  test('the command palette shows chords, and every default binds a registered command', async ({ app: page }) => {
    await boot(page);
    const m = await mod(page);
    await focusChrome(page);
    await page.keyboard.press(`${m}+Shift+p`);
    await page.keyboard.type('open keyboard shortcuts');
    const item = page.locator('.suggest-item').first();
    await expect(item).toContainText('Open keyboard shortcuts');
    await expect(item.locator('.kc-chord')).toHaveCount(2);
    await page.keyboard.press('Escape');
    const missing = await page.evaluate(() => {
      const c = window.__tessera!.commands;
      return [...new Set(c.resolved().filter((b) => b.source === 'default' && !c.get(b.command)).map((b) => b.command))];
    });
    console.log('default bindings for unregistered commands:', missing.join(', ') || 'none');
    // Features that are off by default register their commands only when enabled, and the terminal only in the desktop app.
    expect(missing.filter((id) => !/^(sync|canvas|daily-notes|templates|bookmarks|backlinks|graph|terminal):/.test(id))).toEqual([]);
  });

  test('screenshots of the shortcut editor', async ({ app: page }) => {
    mkdirSync(SHOTS, { recursive: true });
    await boot(page);
    await page.evaluate(async () => {
      const c = window.__tessera!.commands;
      await c.updateUserRules(() => [{ key: 'mod+shift+y', command: 'theme:toggle' }, { key: 'mod+n', command: 'workspace:split-down' }]);
      await c.execute('app:open-hotkeys');
    });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(SHOTS, `kb-table-${theme}.png`) });
      await page.locator('.kb-row').nth(2).dblclick();
      await page.keyboard.press('ControlOrMeta+Shift+p');
      await page.waitForTimeout(100);
      await page.screenshot({ path: join(SHOTS, `kb-recorder-${theme}.png`) });
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.__tessera!.commands.execute('app:print-keyboard-cheat-sheet'));
      await page.waitForSelector('.kb-cheat');
      await page.screenshot({ path: join(SHOTS, `kb-cheatsheet-${theme}.png`) });
      await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys-json'));
      await page.waitForSelector('.kb-json-text');
      await page.screenshot({ path: join(SHOTS, `kb-json-${theme}.png`) });
      await page.evaluate(() => window.__tessera!.commands.execute('app:open-hotkeys'));
      await page.waitForSelector('.kb-row');
    }
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await page.keyboard.type('toggle');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, 'palette-dark.png') });
  });
});
