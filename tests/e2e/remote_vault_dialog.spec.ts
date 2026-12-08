import { expect, ORIGIN, test } from './harness';

/**
 * The browser build has no `tesseraNative`, and the shell is fixed at build time. These tests need an
 * Electron-mode build (`vite build --mode electron`) served by the harness, with a fake bridge injected
 * before the page loads. Nothing here reaches an SSH host.
 */

type Call = { fn: string; args: unknown[] };
declare global {
  interface Window {
    __remoteCalls: Call[];
  }
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    if (location.origin !== 'http://localhost:4173') return;
    const calls: Call[] = [];
    window.__remoteCalls = calls;
    const tree: Record<string, { parent: string | null; dirs: string[] }> = {
      '/home': { parent: '/', dirs: ['alice'] },
      '/home/alice': { parent: '/home', dirs: ['notes', 'projects'] },
      '/home/alice/notes': { parent: '/home/alice', dirs: ['archive', 'daily'] },
      '/home/alice/notes/archive': { parent: '/home/alice/notes', dirs: [] },
      '/home/alice/notes/daily': { parent: '/home/alice/notes', dirs: [] },
      '/home/alice/projects': { parent: '/home/alice', dirs: [] },
    };
    const slow = () => new Promise((r) => setTimeout(r, 120));
    const remote = {
      hosts: async () => ['bigbase', 'bigbox', 'gpu-1'],
      browse: async (host: string, path: string, nodePath?: string) => {
        calls.push({ fn: 'browse', args: [host, path, nodePath] });
        await slow();
        if (host === 'bad') throw new Error(`Error invoking remote method 'remote:browse': Error: ${JSON.stringify({ kind: 'auth', message: 'The server refused the SSH login.', stderr: 'alice@bad: Permission denied (publickey).\nsecond stderr line' })}`);
        const p = path || '/home/alice';
        const node = tree[p];
        if (!node) throw new Error(JSON.stringify({ kind: 'vault', message: 'No such folder', stderr: '' }));
        return { path: p, ...node };
      },
      add: async (host: string, path: string, name?: string, nodePath?: string) => {
        calls.push({ fn: 'add', args: [host, path, name, nodePath] });
        return { id: 'r1', name: name ?? 'x', remote: { host, path }, lastOpened: 0 };
      },
      status: async () => ({ state: 'connected', pending: 0, stderr: [] }),
      reconnect: async () => {},
      rescan: async () => {},
      onStatus: () => () => {},
    };
    (window as unknown as { tesseraNative: unknown }).tesseraNative = {
      platform: 'darwin',
      vaults: { list: async () => [], get: async () => null, lastOpenedId: async () => null, markOpened: async () => {}, remove: async () => {} },
      fs: { onEvents: () => () => {} },
      onCommand: () => () => {},
      onOpenUrl: () => () => {},
      openExternal: async () => {},
      remote,
    };
  });
});

const calls = (page: import('@playwright/test').Page) => page.evaluate(() => window.__remoteCalls);

// The web build has no desktop start screen, so the suite's default build skips these tests.
let desktopBuild: boolean | undefined;

async function openDialog(page: import('@playwright/test').Page) {
  await page.goto(ORIGIN);
  desktopBuild ??= await page.getByTestId('open-remote-vault').waitFor({ timeout: 4000 }).then(() => true, () => false);
  test.skip(!desktopBuild, 'needs a build made with vite build --mode electron');
  await page.getByTestId('open-remote-vault').click();
  const dialog = page.getByRole('dialog', { name: 'Open remote vault' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('suggests SSH config hosts as the user types and browses the chosen one', async ({ app }) => {
  const dialog = await openDialog(app);
  const host = dialog.getByLabel('Host', { exact: true });
  await expect(host).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'gpu-1' })).toBeVisible();
  await host.fill('big');
  await expect(dialog.getByRole('button', { name: 'bigbase' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'bigbox' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'gpu-1' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'bigbase' }).click();
  await expect(host).toHaveValue('bigbase');
  await expect(dialog.getByLabel('Folder path')).toHaveValue('/home/alice');
  expect(await calls(app)).toEqual([{ fn: 'browse', args: ['bigbase', '', undefined] }]);
});

test('shows a spinner while connecting', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByLabel('Host', { exact: true }).fill('box');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'installs the Tessera server' })).toBeVisible();
  await expect(dialog.getByLabel('Folder path')).toHaveValue('/home/alice');
});

test('browses into a folder and back up', async ({ app }) => {
  const dialog = await openDialog(app);
  const host = dialog.getByLabel('Host', { exact: true });
  await host.fill('box');
  await host.press('Enter');
  const path = dialog.getByLabel('Folder path');
  await expect(path).toHaveValue('/home/alice');
  const list = dialog.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveText(['notes', 'projects']);

  await list.getByRole('option', { name: 'notes' }).dblclick();
  await expect(path).toHaveValue('/home/alice/notes');
  await expect(list.getByRole('option')).toHaveText(['archive', 'daily']);

  await dialog.getByRole('button', { name: 'Parent folder' }).click();
  await expect(path).toHaveValue('/home/alice');

  // Enter in the list descends into the highlighted folder.
  await list.focus();
  await list.press('Enter');
  await expect(path).toHaveValue('/home/alice/notes');
  await list.press('ArrowDown');
  await list.press('Enter');
  await expect(path).toHaveValue('/home/alice/notes/daily');
  await expect(dialog.getByLabel('Vault name')).toHaveAttribute('placeholder', 'daily');
});

test('goes to a typed path', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByLabel('Host', { exact: true }).fill('box');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  const path = dialog.getByLabel('Folder path');
  await expect(path).toHaveValue('/home/alice');
  await path.fill('/home/alice/projects');
  await path.press('Enter');
  await expect(path).toHaveValue('/home/alice/projects');
  await expect(dialog.getByText('No folders here')).toBeVisible();
});

test('explains an authentication failure and offers the details', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByLabel('Host', { exact: true }).fill('bad');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('never asks for a password');
  await expect(alert).toContainText('ssh bad');
  await expect(alert.getByText('Permission denied (publickey).')).toBeHidden();
  await alert.getByText('Details').click();
  await expect(alert.getByText('Permission denied (publickey).')).toBeVisible();
  await expect(alert.getByText('second stderr line')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Open', exact: true })).toBeDisabled();
});

test('passes the Node path from Advanced to browse', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByText('Advanced').click();
  await dialog.getByLabel('Node path on the server').fill('/opt/node/bin/node');
  await dialog.getByLabel('Host', { exact: true }).fill('box');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(dialog.getByLabel('Folder path')).toHaveValue('/home/alice');
  expect(await calls(app)).toEqual([{ fn: 'browse', args: ['box', '', '/opt/node/bin/node'] }]);
});

test('Open registers the folder with the host, name and node path', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByText('Advanced').click();
  await dialog.getByLabel('Node path on the server').fill('/opt/node/bin/node');
  await dialog.getByLabel('Host', { exact: true }).fill('alice@box');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await dialog.getByRole('option', { name: 'notes' }).dblclick();
  await expect(dialog.getByLabel('Folder path')).toHaveValue('/home/alice/notes');
  await dialog.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(dialog).toBeHidden();
  const add = (await calls(app)).filter((c) => c.fn === 'add');
  expect(add).toEqual([{ fn: 'add', args: ['alice@box', '/home/alice/notes', 'notes', '/opt/node/bin/node'] }]);
});

test('Open uses the typed vault name', async ({ app }) => {
  const dialog = await openDialog(app);
  await dialog.getByLabel('Host', { exact: true }).fill('box');
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(dialog.getByLabel('Folder path')).toHaveValue('/home/alice');
  await dialog.getByLabel('Vault name').fill('Work notes');
  await dialog.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await calls(app)).filter((c) => c.fn === 'add')).toEqual([{ fn: 'add', args: ['box', '/home/alice', 'Work notes', undefined] }]);
});

test('Escape closes the dialog and Tab stays inside it', async ({ app }) => {
  const dialog = await openDialog(app);
  for (let i = 0; i < 12; i++) {
    await app.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await app.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
