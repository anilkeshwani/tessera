import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

/**
 * A remote vault end to end, without SSH: with TESSERA_REMOTE_TEST_LOCAL=1 an unpackaged app runs the
 * remote command with the local `sh` in place of `ssh`, so the server runs on this machine with the
 * Node on PATH (or the one the dialog names). Everything lives in one temporary folder: the vault, the
 * server's state (XDG_STATE_HOME) and the app profile. The SSH config is never read in this mode.
 */

test.describe.configure({ mode: 'serial' });
test.skip(!!process.env.TESSERA_APP_BINARY, 'the remote test seam exists only in an unpackaged app');

const HOST = 'tessera-test-host';
const NAME = 'Remote test vault';
const NOTES: Record<string, string> = {
  'Alpha.md': '# Alpha\n\nThe alpha note about tide pools.\n',
  'Beta.md': '# Beta\n\nA short note.\n',
  'Merge.md': '# Merge\n\nFirst paragraph.\n\nSecond paragraph.\n',
  'Projects/Gamma.md': '# Gamma\n\nInside a subfolder.\n',
};

let root: string;
let vault: string;
let env: Record<string, string>;
let userData: string;
let ctx: Launched;

const onDisk = (rel: string) => readFileSync(join(vault, rel), 'utf8');
const row = (page: Page, path: string) => page.locator(`.fx-row[data-path="${path}"]`);
// Explorer clicks may open tabs; only the active tab's editor is visible.
const editor = (page: Page) => page.locator('.cm-content:visible').first();
const statusItem = (page: Page) => page.locator('.rv-status');

async function eventually<T>(fn: () => T, ok: (v: T) => boolean, ms = 35_000): Promise<T> {
  const end = Date.now() + ms;
  let v = fn();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 200));
    v = fn();
  }
  return v;
}

async function openNote(page: Page, path: string, text: string): Promise<void> {
  await row(page, path).click();
  await expect(editor(page)).toContainText(text, { timeout: 15_000 });
  // Lets the editor settle before typing, as the local smoke test does.
  await page.waitForTimeout(800);
}

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type(text);
}

async function withPanel(page: Page, fn: (panel: ReturnType<Page['getByRole']>) => Promise<void>): Promise<void> {
  await statusItem(page).click();
  const panel = page.getByRole('dialog', { name: 'Remote vault' });
  await expect(panel).toBeVisible();
  await fn(panel);
  // Escape needs focus inside the panel, which a button that was disabled while focused has dropped.
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
}

const setLinkDown = (l: Launched, down: boolean) =>
  l.app.evaluate((_e, d) => (globalThis as unknown as { __tesseraRemoteTestLink: { setDown(down: boolean): void } }).__tesseraRemoteTestLink.setDown(d), down);

test.beforeAll(async () => {
  buildApp();
  root = realpathSync(tempDir('remote-e2e'));
  vault = join(root, 'vault');
  userData = join(root, 'userdata');
  for (const [rel, text] of Object.entries(NOTES)) {
    mkdirSync(join(vault, rel, '..'), { recursive: true });
    writeFileSync(join(vault, rel), text);
  }
  mkdirSync(join(root, 'state'));
  env = { TESSERA_REMOTE_TEST_LOCAL: '1', XDG_STATE_HOME: join(root, 'state') };
  ctx = await launch({ userData, env });
});

test.afterAll(async () => {
  await ctx?.app.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

test('opens a folder as a remote vault through the dialog', async () => {
  const { page } = ctx;
  await page.getByTestId('open-remote-vault').click();
  const dialog = page.getByRole('dialog', { name: 'Open remote vault' });
  await expect(dialog).toBeVisible();
  // The host list is the seam's fixed one, never the SSH config.
  await expect(dialog.getByRole('button', { name: HOST })).toBeVisible();
  await dialog.getByLabel('Host', { exact: true }).fill(HOST);
  // A Node path with characters the bootstrap refuses is left to the PATH lookup.
  if (/^[A-Za-z0-9._/+-]+$/.test(process.execPath)) {
    await dialog.locator('summary', { hasText: 'Advanced' }).click();
    await dialog.getByLabel('Node path on the server').fill(process.execPath);
  }
  await dialog.getByRole('button', { name: 'Connect' }).click();
  const folder = dialog.getByLabel('Folder path');
  await expect(folder).toBeVisible({ timeout: 60_000 });
  await folder.fill(vault);
  await folder.press('Enter');
  await expect(dialog.getByRole('option', { name: 'Projects' })).toBeVisible({ timeout: 30_000 });
  await dialog.getByLabel('Vault name').fill(NAME);
  await dialog.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await waitForWorkspace(page);
});

test('lists the notes and opens one with its text', async () => {
  const { page } = ctx;
  for (const p of ['Alpha.md', 'Beta.md', 'Merge.md', 'Projects']) await expect(row(page, p)).toBeVisible({ timeout: 30_000 });
  await openNote(page, 'Alpha.md', 'The alpha note about tide pools.');
});

test('the status item shows the host as connected', async () => {
  const { page } = ctx;
  await expect(statusItem(page)).toContainText(HOST);
  await expect(statusItem(page).locator('.rv-dot')).toHaveClass(/is-connected/, { timeout: 30_000 });
  await expect(statusItem(page)).toHaveAttribute('aria-label', new RegExp(`^${HOST}: connected`));
});

test('an edit saves to the file on the server', async () => {
  const { page } = ctx;
  await openNote(page, 'Alpha.md', 'The alpha note about tide pools.');
  await typeAtEnd(page, 'Typed in the remote vault.');
  const text = await eventually(() => onDisk('Alpha.md'), (t) => t.includes('Typed in the remote vault.'));
  expect(text).toContain('Typed in the remote vault.');
  expect(text).toContain('The alpha note about tide pools.');
});

test('a change on the server shows in the open note after a rescan', async () => {
  const { page } = ctx;
  await openNote(page, 'Beta.md', 'A short note.');
  writeFileSync(join(vault, 'Beta.md'), '# Beta\n\nChanged on the server, with more words.\n');
  await withPanel(page, async (panel) => {
    await panel.getByRole('button', { name: 'Rescan' }).click();
    await expect(panel.getByRole('button', { name: 'Rescan' })).toBeEnabled({ timeout: 30_000 });
  });
  await expect(editor(page)).toContainText('Changed on the server, with more words.', { timeout: 35_000 });
});

test('an editor edit and a server edit in different paragraphs are merged', async () => {
  const { page } = ctx;
  await openNote(page, 'Merge.md', 'Second paragraph.');
  await typeAtEnd(page, 'Third, from the editor.');
  // Lands before the autosave, which runs a second after the last keystroke.
  writeFileSync(join(vault, 'Merge.md'), NOTES['Merge.md'].replace('First paragraph.', 'First paragraph, changed on the server.'));
  const text = await eventually(() => onDisk('Merge.md'), (t) => t.includes('Third, from the editor.') && t.includes('changed on the server'));
  expect(text).toContain('First paragraph, changed on the server.');
  expect(text).toContain('Third, from the editor.');
  expect(readdirSync(vault).filter((f) => f.includes('(conflict '))).toEqual([]);
  await expect(editor(page)).toContainText('First paragraph, changed on the server.');
});

test('an edit made offline is kept and saved after the connection returns', async () => {
  const { page } = ctx;
  await openNote(page, 'Beta.md', 'Changed on the server');
  await setLinkDown(ctx, true);
  await expect(statusItem(page).locator('.rv-dot')).toHaveClass(/is-offline/, { timeout: 30_000 });
  await typeAtEnd(page, 'Written while offline.');
  // Settings writes queued offline also count here, so the exact note count is read from the panel.
  await expect(statusItem(page).locator('.rv-status-pending')).toHaveText(/^\d+ changes? waiting$/, { timeout: 15_000 });
  await withPanel(page, async (panel) => {
    await expect(panel).toContainText('Notes waiting to save: 1');
  });
  expect(onDisk('Beta.md')).not.toContain('Written while offline.');
  await setLinkDown(ctx, false);
  await expect(statusItem(page).locator('.rv-dot')).toHaveClass(/is-connected/, { timeout: 30_000 });
  const text = await eventually(() => onDisk('Beta.md'), (t) => t.includes('Written while offline.'));
  expect(text).toContain('Written while offline.');
  await expect(statusItem(page).locator('.rv-status-pending')).toHaveCount(0, { timeout: 15_000 });
});

test('after a restart the vault is listed as Remote and opens again', async () => {
  await ctx.app.close();
  ctx = await launch({ userData, env });
  const { page } = ctx;
  // The app reopens the last vault; Switch vault brings back the list.
  await page.waitForSelector('.ws-root, .start', { timeout: 60_000 });
  if (await page.locator('.ws-root').count()) {
    await waitForWorkspace(page);
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
  }
  const entry = page.locator('.start-vault', { hasText: NAME });
  await expect(entry).toBeVisible({ timeout: 30_000 });
  await expect(entry.locator('.start-vault-remote')).toHaveText('Remote');
  await expect(entry).toContainText(`${HOST}:`);
  await entry.click();
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await expect(row(page, 'Alpha.md')).toBeVisible({ timeout: 30_000 });
  await openNote(page, 'Alpha.md', 'Typed in the remote vault.');
});

test('folders made, moved and deleted on the server show in the explorer at once', async () => {
  const { page } = ctx;
  mkdirSync(join(vault, 'Later/Deep'), { recursive: true });
  writeFileSync(join(vault, 'Later/Deep/Inside.md'), '# Inside\n');
  await expect(row(page, 'Later')).toBeVisible({ timeout: 15_000 });
  await row(page, 'Later').click();
  await expect(row(page, 'Later/Deep')).toBeVisible({ timeout: 15_000 });
  await row(page, 'Later/Deep').click();
  await expect(row(page, 'Later/Deep/Inside.md')).toBeVisible({ timeout: 15_000 });

  // A folder moved with its contents: the old rows go and the new ones hold the same notes.
  renameSync(join(vault, 'Later'), join(vault, 'Moved'));
  await expect(row(page, 'Later')).toHaveCount(0, { timeout: 15_000 });
  await expect(row(page, 'Moved')).toBeVisible({ timeout: 15_000 });
  await row(page, 'Moved').click();
  await expect(row(page, 'Moved/Deep')).toBeVisible({ timeout: 15_000 });
  await row(page, 'Moved/Deep').click();
  await expect(row(page, 'Moved/Deep/Inside.md')).toBeVisible({ timeout: 15_000 });

  rmSync(join(vault, 'Moved'), { recursive: true });
  await expect(row(page, 'Moved')).toHaveCount(0, { timeout: 15_000 });
  await expect(row(page, 'Moved/Deep/Inside.md')).toHaveCount(0);
  await expect(row(page, 'Alpha.md')).toBeVisible();
});

const away = () => `${vault}-away`;
const inVaultDialog = (page: Page) => page.getByTestId('remote-missing-open-vault');
const atOpenDialog = (page: Page) => page.getByTestId('remote-missing-open');

test('says so at once when the vault folder goes missing, keeps an edit and saves it when the folder is back', async () => {
  const { page } = ctx;
  await openNote(page, 'Beta.md', 'Written while offline.');
  renameSync(vault, away());
  await expect(inVaultDialog(page)).toBeVisible({ timeout: 15_000 });
  await expect(inVaultDialog(page)).toContainText(`The vault folder ${vault} is no longer on ${HOST}.`);
  await page.getByTestId('remote-missing-keep').click();
  await expect(inVaultDialog(page)).toBeHidden();
  await expect(statusItem(page).locator('.rv-dot')).toHaveClass(/is-failed/);
  await withPanel(page, async (panel) => {
    await expect(panel).toContainText('Folder missing');
    await expect(panel).toContainText(`The vault folder is not on ${HOST}`);
  });
  // The explorer keeps the copy, and an edit waits on this computer.
  await expect(row(page, 'Alpha.md')).toBeVisible();
  await typeAtEnd(page, 'Written while the folder was away.');
  await expect(statusItem(page).locator('.rv-status-pending')).toHaveText(/^\d+ changes? waiting$/, { timeout: 15_000 });
  await page.waitForTimeout(2500);
  expect(existsSync(vault), 'a save never makes the folder again').toBe(false);

  writeFileSync(join(away(), 'While away.md'), '# While away\n');
  renameSync(away(), vault);
  await expect(statusItem(page).locator('.rv-dot')).toHaveClass(/is-connected/, { timeout: 30_000 });
  await expect(page.locator('body')).toContainText(`The vault folder on ${HOST} is available again.`);
  await expect(row(page, 'While away.md')).toBeVisible({ timeout: 15_000 });
  const text = await eventually(() => onDisk('Beta.md'), (t) => t.includes('Written while the folder was away.'));
  expect(text).toContain('Written while the folder was away.');
  await expect(statusItem(page).locator('.rv-status-pending')).toHaveCount(0, { timeout: 15_000 });
});

test('a vault whose folder is gone opens its offline copy only when asked', async () => {
  await ctx.app.close();
  renameSync(vault, away());
  ctx = await launch({ userData, env });
  const { page } = ctx;
  // The app tries the last vault, the server says the folder is not there, and nothing opens.
  await expect(atOpenDialog(page)).toBeVisible({ timeout: 60_000 });
  await expect(atOpenDialog(page)).toContainText(`The folder of "${NAME}" is not at ${HOST}:${vault}.`);
  await expect(page.locator('.ws-root')).toHaveCount(0);
  expect(existsSync(vault)).toBe(false);

  await page.getByTestId('remote-missing-open-copy').click();
  await waitForWorkspace(page);
  await expect(row(page, 'Alpha.md')).toBeVisible({ timeout: 30_000 });
  await openNote(page, 'Alpha.md', 'Typed in the remote vault.');
  await expect(inVaultDialog(page)).toHaveCount(0);
  await withPanel(page, async (panel) => {
    await expect(panel).toContainText('Folder missing');
  });
});

test('a vault whose folder is gone can be removed from the list with its offline copy', async () => {
  await ctx.app.close();
  ctx = await launch({ userData, env });
  const { page } = ctx;
  await expect(atOpenDialog(page)).toBeVisible({ timeout: 60_000 });
  expect(readdirSync(join(userData, 'remote-cache')).length).toBe(1);
  await page.getByTestId('remote-missing-remove').click();
  const confirm = page.getByRole('dialog', { name: `Remove "${NAME}" from the list?` });
  await expect(confirm).toContainText('The offline copy on this computer is deleted');
  await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(atOpenDialog(page)).toBeHidden();
  await expect(page.locator('.start')).toBeVisible();
  await expect(page.locator('.start-vault', { hasText: NAME })).toHaveCount(0);
  expect(readdirSync(join(userData, 'remote-cache'))).toEqual([]);
  // Nothing on the server was touched.
  expect(readFileSync(join(away(), 'Alpha.md'), 'utf8')).toContain('Typed in the remote vault.');
  expect(existsSync(vault)).toBe(false);
});
