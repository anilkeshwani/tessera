import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, makeSmokeVault, shoot, tempDir, waitForWorkspace, type Launched } from './electron_harness';

test.describe.configure({ mode: 'serial' });

let vault: string;
let ctx: Launched;

const focusInTerminal = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.term-panel'));

/** Runs a command whose output goes to a file in the vault, since a WebGL terminal has no text in the DOM. */
async function run(page: Page, expr: string, name: string): Promise<string> {
  const file = join(vault, name);
  await page.keyboard.type(`echo "${expr}" > ${name}.tmp && mv ${name}.tmp ${name}\n`);
  await expect.poll(() => existsSync(file), { timeout: 10_000 }).toBe(true);
  return readFileSync(file, 'utf8').trim();
}

test.beforeAll(async () => {
  buildApp();
  vault = makeSmokeVault();
  // Synthetic dotfiles, so the test never depends on the machine's own.
  const dotfiles = tempDir('zdotdir');
  // Ubuntu's system zshrc runs compinit, which stops to ask about folder permissions on a CI runner.
  writeFileSync(join(dotfiles, '.zshenv'), 'skip_global_compinit=1\n');
  writeFileSync(join(dotfiles, '.zprofile'), 'export FROM_ZPROFILE=login\n');
  writeFileSync(join(dotfiles, '.zshrc'), "bindkey -e\nalias tt='true'\nexport FROM_ZSHRC=interactive\nPROMPT='%F{green}%1~%f %F{blue}$%f '\n");
  ctx = await launch({ vault, env: { SHELL: '/bin/zsh', ZDOTDIR: dotfiles } });
  await waitForWorkspace(ctx.page);
  await ctx.page.evaluate(() => window.__tessera!.workspace.openFile('Smoke note.md'));
  await ctx.page.locator('.cm-content').first().click();
});

test.afterAll(async () => {
  await ctx?.app.close();
});

test('Ctrl+` opens a login shell with the dotfiles in the vault folder', async () => {
  const { page } = ctx;
  await expect(page.locator('.term-host .xterm')).toHaveCount(0);
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('.term-host .xterm')).toBeVisible();
  await expect.poll(() => focusInTerminal(page)).toBe(true);
  const out = await run(page, '$PWD|$FROM_ZPROFILE|$FROM_ZSHRC|$TERM|$TERM_PROGRAM', 'env.txt');
  expect(out).toBe(`${vault}|login|interactive|xterm-256color|Tessera`);
  await page.keyboard.type('ls --color=always | head -5; print -P "%F{red}red%f %F{yellow}yellow%f %F{cyan}cyan%f"\n');
  await page.waitForTimeout(500);
  await shoot(page, ctx.app, 'terminal-open');
});

test('hiding returns focus to the note and keeps the shell', async () => {
  const { page } = ctx;
  await page.keyboard.type('KEEP=alive\n');
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('.term-panel')).toBeHidden();
  expect(await page.evaluate(() => !!document.activeElement?.closest('.cm-content'))).toBe(true);
  await page.keyboard.press('Control+Backquote');
  await expect.poll(() => focusInTerminal(page)).toBe(true);
  expect(await run(page, '$KEEP', 'keep.txt')).toBe('alive');
});

test('dragging the top edge resizes the shell and the height is saved', async () => {
  const { page } = ctx;
  const rows = Number(await run(page, '$LINES', 'rows1.txt'));
  const box = (await page.locator('.term-panel > .ws-resizer').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 120, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.locator('.term-host').click();
  expect(Number(await run(page, '$LINES', 'rows2.txt'))).toBeGreaterThan(rows + 3);
  expect(await page.evaluate(() => window.__tessera!.settings.data<{ height?: number }>('terminal-panel', {}).height)).toBeGreaterThan(350);
});

test('colors follow the theme', async () => {
  const { page } = ctx;
  await page.evaluate(() => window.__tessera!.commands.execute('theme:toggle'));
  await page.waitForTimeout(400);
  await shoot(page, ctx.app, 'terminal-other-scheme');
  const [tile, screen] = await page.evaluate(() => [
    getComputedStyle(document.querySelector('.term-tile')!).backgroundColor,
    getComputedStyle(document.querySelector('.term-host .xterm-scrollable-element')!).backgroundColor,
  ]);
  expect(screen).toBe(tile);
});

test('exit closes the panel and the next toggle starts a fresh shell', async () => {
  const { page } = ctx;
  await page.locator('.term-host').click();
  await page.keyboard.type('exit\n');
  await expect(page.locator('.term-panel')).toBeHidden();
  await page.keyboard.press('Control+Backquote');
  await expect.poll(() => focusInTerminal(page)).toBe(true);
  expect(await run(page, 'new:$KEEP', 'fresh.txt')).toBe('new:');
});

test('Ctrl keys go to the shell where Ctrl is also the app shortcut key', async () => {
  test.skip(process.platform === 'darwin', 'macOS app shortcuts use Cmd');
  const { page } = ctx;
  const tabs = await page.locator('.ws-tab').count();
  // In the app these keys open the quick switcher, make a note, close the tab and clear the terminal.
  // In the shell they walk the history, delete a word and delete to the end of the line.
  await page.keyboard.press('Control+p');
  await page.keyboard.press('Control+n');
  await page.keyboard.press('Control+u');
  await page.keyboard.type('echo one two');
  await page.keyboard.press('Control+w');
  await page.keyboard.type('three four');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Control+k');
  await page.keyboard.type(' > ctrl.txt\n');
  await expect.poll(() => existsSync(join(vault, 'ctrl.txt'))).toBe(true);
  expect(readFileSync(join(vault, 'ctrl.txt'), 'utf8').trim()).toBe('one three');
  expect(await page.locator('.ws-tab').count()).toBe(tabs);
  expect(await focusInTerminal(page)).toBe(true);
  // Ctrl+Shift+V pastes here; in a note the same key toggles the reading view.
  await ctx.app.evaluate(({ clipboard }) => clipboard.writeText('from-the-clipboard'));
  await page.keyboard.type('echo ');
  await page.keyboard.press('Control+Shift+v');
  await page.waitForTimeout(300);
  await page.keyboard.type(' > paste.txt\n');
  await expect.poll(() => existsSync(join(vault, 'paste.txt'))).toBe(true);
  expect(readFileSync(join(vault, 'paste.txt'), 'utf8').trim()).toBe('from-the-clipboard');
});

test('Cmd+W in the terminal ends the shell and leaves the tab open', async () => {
  test.skip(process.platform !== 'darwin', 'only macOS has a key apart from Ctrl for it');
  const { page } = ctx;
  const pid = Number(await run(page, '$$', 'pid.txt'));
  const tabs = await page.locator('.ws-tab').count();
  await page.keyboard.press('Meta+w');
  await expect(page.locator('.term-panel')).toBeHidden();
  expect(await page.locator('.ws-tab').count()).toBe(tabs);
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  await expect.poll(alive).toBe(false);
  expect(ctx.logs.filter((l) => /terminal|xterm|Content Security/i.test(l))).toEqual([]);
});
