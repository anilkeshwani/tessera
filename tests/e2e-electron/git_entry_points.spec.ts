import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

// Throwaway repository, no global or system config, a dummy identity and no remote.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

const body = (tag: string) => Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the ${tag} note about tide pools.`).join('\n');

function makeRepo(): string {
  const vault = join(tempDir('git-entry'), 'vault');
  mkdirSync(vault);
  git(vault, 'init', '-b', 'main');
  // The app writes its own settings under .tessera; keep them out of the status.
  appendFileSync(join(vault, '.git/info/exclude'), '.tessera/\n');
  writeFileSync(join(vault, 'Alpha.md'), `# Alpha\n\n${body('alpha')}\n`);
  writeFileSync(join(vault, 'Beta.md'), '# Beta\n\nA short note.\n');
  writeFileSync(join(vault, 'logo.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(vault, 'add', '-A');
  git(vault, 'commit', '-m', 'Initial notes');
  return vault;
}

const statusButton = (page: Page) => page.locator('.gh-status-btn[aria-haspopup="menu"]');
const menuItem = (page: Page, label: string | RegExp) => page.locator('.menu-item', { hasText: label });
const badge = (page: Page) => page.locator('[data-testid="git-note-changes"]');
const activeTab = (page: Page) => page.locator('.ws-tab.is-active .ws-tab-title');

async function ready(page: Page): Promise<void> {
  await waitForWorkspace(page);
  await page.waitForFunction(() => !!window.__tessera!.commands.get('git:open-all-changes'), null, { timeout: 60_000 });
}
const openNote = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);

async function typeIntoNote(page: Page, text: string): Promise<void> {
  await page.locator('.cm-content').first().click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type(text);
}

test.describe.configure({ mode: 'serial' });

test.describe('Git entry points in a repository', () => {
  let l: Launched;
  let vault: string;

  test.beforeAll(async () => {
    vault = makeRepo();
    l = await launch({ vault, env: GIT_ENV });
    await ready(l.page);
    await openNote(l.page, 'Alpha.md');
  });
  test.afterAll(async () => {
    await l?.app.close();
  });

  test('the branch indicator is a menu button that states the branch in words', async () => {
    const { page } = l;
    const btn = statusButton(page);
    await expect(btn).toBeVisible({ timeout: 30_000 });
    await expect(btn).toHaveAttribute('aria-label', /^Git: main, no changes.*Open Git menu$/);
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await expect(btn).toHaveAttribute('title', /Git actions:/);
  });

  test('a clean repository disables the changes items', async () => {
    const { page } = l;
    await statusButton(page).click();
    await expect(page.locator('.menu')).toBeVisible();
    await expect(menuItem(page, 'Open source control')).not.toHaveAttribute('aria-disabled', 'true');
    await expect(menuItem(page, 'Open all changes')).toHaveAttribute('aria-disabled', 'true');
    await expect(menuItem(page, 'Open changes of current note')).toHaveAttribute('aria-disabled', 'true');
    await expect(menuItem(page, 'Open changes of last commit')).not.toHaveAttribute('aria-disabled', 'true');
    await expect(statusButton(page)).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator('.menu')).toHaveCount(0);
    await expect(statusButton(page)).toHaveAttribute('aria-expanded', 'false', { timeout: 3000 });
  });

  test('editing a note shows the header indicator, which opens that note\'s diff', async () => {
    const { page } = l;
    await expect(badge(page)).toHaveCount(0);
    await typeIntoNote(page, '\nA new line about starfish.');
    await expect(badge(page)).toBeVisible({ timeout: 15_000 });
    await expect(badge(page)).toContainText('Changes');
    await expect(badge(page)).toContainText(/\+\d/, { timeout: 5000 });
    await expect(badge(page)).toHaveAttribute('aria-label', /Open changes of Alpha: \d+ lines? added, \d+ lines? removed/);
    await badge(page).click();
    await expect(page.locator('.gd')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.gd-file').first()).toContainText('Alpha.md');
    await expect(activeTab(page)).toHaveText('Changes: Alpha');
    await expect(page.locator('.gd-line.gd-add', { hasText: 'starfish' })).toBeVisible();
    await expect(page.locator('.gd-sides')).toContainText('Working tree');
    await expect(page.locator('.gd-sides')).toContainText('Index');
  });

  test('the branch menu opens all changes with the file count, and the note and last-commit diffs', async () => {
    const { page } = l;
    writeFileSync(join(vault, 'Beta.md'), '# Beta\n\nA short note, changed.\n');
    await expect(menuLabel(page)).resolves.toMatch(/\(2 files\)/);
    await menuItem(page, /Open all changes/).click();
    await expect(activeTab(page)).toHaveText('All changes');
    await expect(page.locator('.gd-file:not(.is-sticky)')).toHaveCount(2);

    await openNote(page, 'Alpha.md');
    await statusButton(page).click();
    await expect(menuItem(page, 'Open changes of current note')).not.toHaveAttribute('aria-disabled', 'true');
    await menuItem(page, 'Open changes of current note').click();
    await expect(activeTab(page)).toHaveText('Changes: Alpha');

    await statusButton(page).click();
    await menuItem(page, 'Open changes of last commit').click();
    await expect(activeTab(page)).toHaveText(/^[0-9a-f]{7}: Initial notes$/);
    await expect(page.locator('.gd-sides')).toContainText(/[0-9a-f]{7}\^/);
  });

  test('F7 and Shift+F7 move between changes with a visible position', async () => {
    const { page } = l;
    await page.evaluate(() => window.__tessera!.commands.execute('git:open-all-changes'));
    await expect(page.locator('.gd-file:not(.is-sticky)')).toHaveCount(2, { timeout: 15_000 });
    const pos = page.locator('.gd-changepos');
    await expect(page.getByRole('button', { name: /^Next change \(F7\)$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Previous change \(.*F7\)$/ })).toBeVisible();
    // No click first: the diff takes focus when it opens.
    await page.keyboard.press('F7');
    await expect(pos).toHaveText(/^Change 1 of \d+$/);
    const total = Number((await pos.innerText()).match(/of (\d+)/)![1]);
    expect(total).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.gd-line.is-current').first()).toBeVisible();
    for (let i = 2; i <= total; i++) {
      await page.keyboard.press('F7');
      await expect(pos).toHaveText(`Change ${i} of ${total}`);
    }
    await page.keyboard.press('F7');
    await expect(pos).toHaveText(`Change 1 of ${total}`);
    await page.keyboard.press('Shift+F7');
    await expect(pos).toHaveText(`Change ${total} of ${total}`);
  });

  test('the diff names both sides, shows hunk buttons without hovering and handles empty and binary states', async () => {
    const { page } = l;
    git(vault, 'add', 'Beta.md');
    await page.evaluate(() => window.__tessera!.commands.execute('git:open-staged'));
    await expect(page.locator('.gd-hunk-btn', { hasText: 'Unstage hunk' }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid="git-diff-sides"]')).toContainText('HEAD');
    await expect(page.locator('[data-testid="git-diff-sides"]')).toContainText('Index');
    await expect(page.getByRole('button', { name: 'Side by side' })).toBeVisible();

    git(vault, 'reset', '-q');
    await expect(page.locator('.gd-state-title')).toHaveText('Nothing is staged', { timeout: 15_000 });
    await expect(page.locator('.gd-summary')).toHaveText('No files changed');

    writeFileSync(join(vault, 'logo.bin'), Buffer.from([0, 9, 9, 9, 0, 1, 2]));
    git(vault, 'add', 'logo.bin');
    await expect(page.locator('.gd-file:not(.is-sticky)', { hasText: 'logo.bin' })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.gd-file:not(.is-sticky) .gd-tag')).toHaveText('Binary');
    await expect(page.locator('.gd-note')).toContainText('Binary file changed');
    await expect(page.locator('.gd-file:not(.is-sticky) .gd-counts')).toHaveCount(0);
    git(vault, 'reset', '-q');
  });

  test('the menu opens from the keyboard and runs an item with Enter', async () => {
    const { page } = l;
    // A pointer resting over the menu would hover an item and change which one the arrow keys start from.
    await page.mouse.move(5, 5);
    await statusButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.menu')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('.menu')).toHaveCount(0);
    await expect(page.locator('.gs')).toBeVisible({ timeout: 10_000 });
  });

  test('the note menus offer Open changes and Show history', async () => {
    const { page } = l;
    await openNote(page, 'Alpha.md');
    await page.getByRole('button', { name: 'More options' }).first().click();
    await expect(menuItem(page, 'Open changes')).toBeVisible();
    await expect(menuItem(page, 'Show history')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
    const row = page.locator('[data-path="Alpha.md"]').first();
    await row.click({ button: 'right' });
    await expect(menuItem(page, 'Open changes')).toBeVisible();
    await menuItem(page, 'Show history').click();
    await expect(page.locator('.gh-root')).toBeVisible({ timeout: 10_000 });
  });

  test('committing clears the indicator and the changes items', async () => {
    const { page } = l;
    await openNote(page, 'Alpha.md');
    await expect(badge(page)).toBeVisible();
    git(vault, 'add', '-A');
    git(vault, 'commit', '-m', 'Add a line about starfish');
    await expect(badge(page)).toHaveCount(0, { timeout: 15_000 });
    await page.getByRole('button', { name: 'More options' }).first().click();
    await expect(menuItem(page, 'Show history')).toBeVisible();
    await expect(menuItem(page, 'Open changes')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await statusButton(page).click();
    await expect(menuItem(page, 'Open all changes')).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
  });
});

/** The text of the all-changes menu entry, read with the menu open. */
async function menuLabel(page: Page): Promise<string> {
  await expect.poll(async () => {
    await page.keyboard.press('Escape');
    await statusButton(page).click();
    return (await menuItem(page, /Open all changes/).innerText()).trim();
  }, { timeout: 15_000 }).toMatch(/\(2 files\)/);
  return (await menuItem(page, /Open all changes/).innerText()).trim();
}

test.describe('Git entry points outside a repository', () => {
  test('a plain folder shows no branch menu, no indicator and no note items', async () => {
    const vault = tempDir('git-entry-plain');
    writeFileSync(join(vault, 'Note.md'), '# Note\n\nPlain text.\n');
    const p = await launch({ vault, env: GIT_ENV });
    try {
      await waitForWorkspace(p.page);
      await p.page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 60_000 });
      await openNote(p.page, 'Note.md');
      await typeIntoNote(p.page, '\nMore text.');
      await p.page.waitForTimeout(2500);
      await expect(statusButton(p.page)).toHaveCount(0);
      await expect(badge(p.page)).toHaveCount(0);
      await p.page.getByRole('button', { name: 'More options' }).first().click();
      await expect(p.page.locator('.menu')).toBeVisible();
      await expect(menuItem(p.page, 'Show history')).toHaveCount(0);
      await expect(menuItem(p.page, 'Open changes')).toHaveCount(0);
    } finally {
      await p.app.close();
    }
  });
});
