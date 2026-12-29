import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

// Throwaway repositories only: no global or system git config, a dummy identity and a local bare remote.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const SHOTS = process.env.GIT_SHOTS ?? '';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the ${tag} note about gardens and rivers.`).join('\n');

function makeRepo(): { vault: string; remote: string } {
  const base = tempDir('git');
  const remote = join(base, 'remote.git');
  const vault = join(base, 'vault');
  mkdirSync(vault);
  git(base, 'init', '--bare', '-b', 'main', remote);
  git(vault, 'init', '-b', 'main');
  writeFileSync(join(vault, 'Alpha.md'), `# Alpha\n\n${lines(30, 'alpha')}\n`);
  writeFileSync(join(vault, 'Beta.md'), '# Beta\n\nA short note.\n');
  git(vault, 'add', '-A');
  git(vault, 'commit', '-m', 'Initial notes');
  git(vault, 'remote', 'add', 'origin', remote);
  git(vault, 'push', '-u', 'origin', 'main');
  return { vault, remote };
}

let l: Launched;
let repo: { vault: string; remote: string };

async function openPane(page: Page): Promise<void> {
  await page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 30_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('git:open'));
  await page.waitForSelector('.gs');
}
const refresh = (page: Page) => page.evaluate(() => window.__tessera!.commands.execute('git:refresh'));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  repo = makeRepo();
  // Alpha gets two separate hunks; Gamma is untracked.
  const alpha = lines(30, 'alpha').split('\n');
  alpha[2] = 'Line 3 changed: the first hunk.';
  alpha[26] = 'Line 27 changed: the second hunk.';
  writeFileSync(join(repo.vault, 'Alpha.md'), `# Alpha\n\n${alpha.join('\n')}\n`);
  writeFileSync(join(repo.vault, 'Gamma.md'), '# Gamma\n\nNew note.\n');
  l = await launch({ vault: repo.vault, env: GIT_ENV });
  await waitForWorkspace(l.page);
});

test.afterAll(async () => {
  await l?.app.close();
});

test('pane lists changes and stages a file', async () => {
  const { page } = l;
  await openPane(page);
  await expect(page.locator('.gs-file', { hasText: 'Alpha.md' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.gs-file', { hasText: 'Gamma.md' }).locator('.gs-badge')).toHaveText('U');
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'pane-changes.png') });
  await page.locator('.gs-file', { hasText: 'Gamma.md' }).hover();
  await page.locator('.gs-file', { hasText: 'Gamma.md' }).getByLabel('Stage changes').click();
  await expect(page.locator('.gs-group', { hasText: 'Staged changes' })).toBeVisible();
  expect(git(repo.vault, 'diff', '--cached', '--name-only').trim()).toBe('Gamma.md');
  await page.locator('.gs-file', { hasText: 'Gamma.md' }).hover();
  await page.locator('.gs-file', { hasText: 'Gamma.md' }).getByLabel('Unstage changes').click();
  await expect.poll(() => git(repo.vault, 'diff', '--cached', '--name-only').trim()).toBe('');
});

test('diff view stages one hunk of two and renders both layouts', async () => {
  const { page } = l;
  await page.locator('.gs-file', { hasText: 'Alpha.md' }).click();
  await expect(page.locator('.gd-hunk')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator('.gd-line.gd-add').first()).toBeVisible();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'diff-unified.png') });
  await page.locator('.gd-hunk').first().hover();
  await page.locator('.gd-hunk').first().getByText('Stage hunk').click();
  await expect.poll(() => git(repo.vault, 'diff', '--cached'), { timeout: 10_000 }).toContain('Line 3 changed');
  expect(git(repo.vault, 'diff', '--cached')).not.toContain('Line 27 changed');
  await expect(page.locator('.gd-hunk')).toHaveCount(1, { timeout: 10_000 });
  await page.getByRole('button', { name: 'Side by side' }).click();
  await expect(page.locator('.gd-split').first()).toBeVisible();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'diff-split.png') });
  await page.getByRole('button', { name: 'Unified' }).click();
  await expect(page.locator('.gd-line').first()).toBeVisible();
});

test('commit with message and push to the bare remote', async () => {
  const { page } = l;
  await page.locator('.gs-message').fill('Change the first paragraph');
  await page.locator('.gs-message').press('ControlOrMeta+Enter');
  await expect.poll(() => git(repo.vault, 'log', '-1', '--format=%s').trim(), { timeout: 10_000 }).toBe('Change the first paragraph');
  await refresh(page);
  await expect(page.locator('.gs-primary')).toContainText(/Commit all|Sync changes/);
  await page.evaluate(() => window.__tessera!.commands.execute('git:push'));
  await expect.poll(() => git(repo.remote, 'rev-parse', 'main').trim(), { timeout: 15_000 }).toBe(git(repo.vault, 'rev-parse', 'HEAD').trim());
});

test('discard asks first; palette runs stage all', async () => {
  const { page } = l;
  await page.locator('.gs-file', { hasText: 'Alpha.md' }).hover();
  await page.locator('.gs-file', { hasText: 'Alpha.md' }).getByLabel('Discard changes').click();
  await expect(page.locator('.modal')).toContainText('Discard changes');
  await page.locator('.modal').getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => git(repo.vault, 'status', '--porcelain', 'Alpha.md').trim(), { timeout: 10_000 }).toBe('');
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await page.keyboard.type('Git: stage all');
  await page.keyboard.press('Enter');
  // The app's own .tessera files are changes too, so check for the note.
  await expect.poll(() => git(repo.vault, 'diff', '--cached', '--name-only'), { timeout: 10_000 }).toContain('Gamma.md');
});

test('not a repository, then initialize', async () => {
  const vault = tempDir('plain');
  writeFileSync(join(vault, 'Note.md'), '# Note\n');
  const p = await launch({ vault, env: GIT_ENV });
  try {
    await waitForWorkspace(p.page);
    await openPane(p.page);
    await p.page.getByRole('button', { name: 'Initialize repository' }).click();
    await expect(p.page.locator('.gs-file', { hasText: 'Note.md' })).toBeVisible({ timeout: 15_000 });
    expect(git(vault, 'rev-parse', '--is-inside-work-tree').trim()).toBe('true');
  } finally {
    await p.app.close();
  }
});
