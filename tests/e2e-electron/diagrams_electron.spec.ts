import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, tempDir, waitForWorkspace, type Launched } from './electron_harness';

// Throwaway repository only: no global or system git config and a dummy identity.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });
const fixture = (name: string) => readFileSync(join(ROOT, 'tests/fixtures/diagrams', name), 'utf8');

let l: Launched;
let vault: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  vault = join(tempDir('diagrams'), 'vault');
  mkdirSync(vault);
  git(vault, 'init', '-b', 'main');
  writeFileSync(join(vault, 'Services.drawio'), fixture('compare_old.drawio'));
  writeFileSync(join(vault, 'Note.md'), '# Note\n');
  git(vault, 'add', '-A');
  git(vault, 'commit', '-m', 'Add a diagram');
  writeFileSync(join(vault, 'Services.drawio'), fixture('compare_new.drawio'));
  l = await launch({ vault, env: GIT_ENV });
  await waitForWorkspace(l.page);
});

test.afterAll(async () => {
  await l?.app.close();
});

test('the app protocol serves the frame page with its policy header', async () => {
  const csp = await l.app.evaluate(async ({ net }) => {
    const res = await net.fetch('app://tessera/diagrams/frame.html');
    return res.headers.get('content-security-policy');
  });
  expect(csp).toContain('sandbox allow-scripts');
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).toContain("connect-src 'none'");
});

test('a diagram opens, edits and saves to disk', async () => {
  const { page } = l;
  writeFileSync(join(vault, 'Fresh.drawio'), fixture('compare_old.drawio'));
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fresh.drawio'));
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  const frame = page.locator('.dg-stage iframe').contentFrame();
  await expect(frame.locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
  // The frame stays sandboxed with an opaque origin inside Electron too.
  const origin = await page.locator('.dg-stage iframe').evaluate((f: HTMLIFrameElement) => f.getAttribute('sandbox'));
  expect(origin).toBe('allow-scripts');
  const before = (readFileSync(join(vault, 'Fresh.drawio'), 'utf8').match(/vertex="1"/g) ?? []).length;
  await page.locator('.dg-rail-btn[data-tool="rect"]').click();
  await expect.poll(() => (readFileSync(join(vault, 'Fresh.drawio'), 'utf8').match(/vertex="1"/g) ?? []).length, { timeout: 15_000 }).toBe(before + 1);
  expect(l.logs.filter((x) => x.startsWith('pageerror'))).toEqual([]);
});

test('source control opens a changed diagram in the diagram diff', async () => {
  const { page } = l;
  await page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 30_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('git:open'));
  const row = page.locator('.gs-file', { hasText: 'Services.drawio' });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  const view = page.getByTestId('diagram-diff');
  await expect(view).toBeVisible({ timeout: 15_000 });
  await expect(view.locator('.dgd-list')).toContainText("Relabeled: 'Auth' to 'Auth service'");
  const frames = view.locator('.dgd-stage iframe');
  await expect(frames).toHaveCount(2);
  for (const i of [0, 1]) await expect(frames.nth(i).contentFrame().locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
  // Viewing the diff writes nothing.
  expect(git(vault, 'status', '--porcelain', 'Services.drawio').trim()).toBe('M Services.drawio');
  expect(readFileSync(join(vault, 'Services.drawio'), 'utf8')).toBe(fixture('compare_new.drawio'));
});
