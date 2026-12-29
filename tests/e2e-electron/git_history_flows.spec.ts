import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, waitForWorkspace, DOC_END } from './electron_harness';

/** Where the screenshots of this spec go. Override with TESSERA_GIT_SHOTS. */
const SHOTS = process.env.TESSERA_GIT_SHOTS ?? join(tmpdir(), 'tessera-git-shots');

// A throwaway repository under the temp dir. No global or system config, a dummy identity and a local
// bare repository as the only remote, so nothing in this spec touches the network or the user's setup.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Ada Example',
  GIT_AUTHOR_EMAIL: 'ada@example.test',
  GIT_COMMITTER_NAME: 'Ada Example',
  GIT_COMMITTER_EMAIL: 'ada@example.test',
  GIT_TERMINAL_PROMPT: '0',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
}

function write(dir: string, name: string, text: string): void {
  writeFileSync(join(dir, name), text);
}

let tick = 0;
function commit(dir: string, message: string, date = 1_700_000_000 + 3600 * ++tick): void {
  const iso = `${date} +0000`;
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir, env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso } });
}

interface Fixture {
  vault: string;
  remote: string;
}

/** Branches, a merge, tags, a stash and a local bare remote, with invented note text. */
function makeRepo(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'tessera-git-e2e-'));
  const vault = join(root, 'vault');
  const remote = join(root, 'remote.git');
  mkdirSync(vault);
  mkdirSync(join(vault, '.tessera'));
  git(root, 'init', '-q', '--bare', remote);
  git(vault, 'init', '-q', '-b', 'main');
  git(vault, 'config', 'user.name', GIT_ENV.GIT_AUTHOR_NAME);
  git(vault, 'config', 'user.email', GIT_ENV.GIT_AUTHOR_EMAIL);
  // The app writes its settings under .tessera; keep that out of the status.
  appendFileSync(join(vault, '.git/info/exclude'), '.tessera/\n');
  write(vault, 'Garden plan.md', '# Garden plan\n\nPlant the beans in May.\nWater the ferns twice a week.\n');
  write(vault, 'Shopping.md', '# Shopping\n\n- oat milk\n- tea\n');
  git(vault, 'add', '-A');
  commit(vault, 'Add garden plan and shopping list');
  write(vault, 'Garden plan.md', '# Garden plan\n\nPlant the beans in May.\nWater the ferns twice a week.\nMove the pots inside in October.\n');
  git(vault, 'commit', '-q', '-a', '-m', 'Note the October move', '--date', '1700007200 +0000');
  git(vault, 'tag', 'v0.1');
  git(vault, 'checkout', '-q', '-b', 'feature/side');
  write(vault, 'Side idea.md', '# Side idea\n\nA small cold frame.\n');
  git(vault, 'add', '-A');
  commit(vault, 'Sketch a cold frame');
  git(vault, 'checkout', '-q', 'main');
  write(vault, 'Shopping.md', '# Shopping\n\n- oat milk\n- tea\n- lemons\n');
  git(vault, 'commit', '-q', '-a', '-m', 'Add lemons to the list');
  git(vault, 'merge', '-q', '--no-ff', 'feature/side', '-m', 'Merge the cold frame sketch');
  git(vault, 'tag', '-a', 'v1.0', '-m', 'First full plan');
  git(vault, 'checkout', '-q', '-b', 'topic/pick');
  write(vault, 'Pick me.md', '# Pick me\n\nA note for the cherry-pick test.\n');
  git(vault, 'add', '-A');
  commit(vault, 'Pick me');
  git(vault, 'checkout', '-q', 'main');
  git(vault, 'remote', 'add', 'origin', remote);
  git(vault, 'push', '-q', '-u', 'origin', 'main', '--tags');
  write(vault, 'Shopping.md', '# Shopping\n\n- oat milk\n- tea\n- lemons\n- a stashed idea\n');
  git(vault, 'stash', 'push', '-q', '-m', 'fixture stash');
  return { vault, remote };
}

const palette = async (page: Page, text: string) => {
  await page.keyboard.press('ControlOrMeta+Shift+p');
  await page.locator('.suggest-input').fill(text);
  await page.keyboard.press('Enter');
};
const pickerChoose = async (page: Page, query: string) => {
  await page.locator('.suggest-input').fill(query);
  await expect(page.locator('.suggest-item').first()).toBeVisible();
  await page.keyboard.press('Enter');
};
const answer = async (page: Page, text: string) => {
  const input = page.locator('.dialog-input');
  await expect(input).toBeVisible();
  await input.fill(text);
  await page.keyboard.press('Enter');
};
const waitFor = async (fn: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('timed out waiting for the repository state');
};

test.describe('git history and flows', () => {
  test('history, branch, tag, stash, cherry-pick, file history and gutter', async () => {
    mkdirSync(SHOTS, { recursive: true });
    const { vault } = makeRepo();
    const l = await launch({ vault, env: GIT_ENV });
    const page = l.page;
    try {
      await waitForWorkspace(page);
      await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
      // The Git feature loads after startup; wait until its commands exist.
      await page.waitForFunction(() => !!window.__tessera!.commands.get('git:show-history'), undefined, { timeout: 60_000 });

      await page.waitForFunction(() => window.__tessera!.commands.get('git:show-history')?.check?.(true) === true, undefined, { timeout: 30_000 });

      // History shows the graph, the refs and the merge.
      await page.evaluate(() => window.__tessera!.commands.execute('git:show-history'));
      await expect(page.locator('.gh-root')).toBeVisible();
      const expectedCommits = Number(git(vault, 'rev-list', '--all', '--count'));
      await expect.poll(() => page.locator('.gh-row').count()).toBeGreaterThanOrEqual(Math.min(expectedCommits, 6));
      await expect(page.locator('.gh-graph').first()).toBeVisible();
      await expect(page.locator('.gh-chip-head').first()).toHaveText('HEAD');
      await expect(page.locator('.gh-chip-local', { hasText: 'main' }).first()).toBeVisible();
      await expect(page.locator('.gh-chip-remote', { hasText: 'origin/main' }).first()).toBeVisible();
      await expect(page.locator('.gh-chip-tag', { hasText: 'v1.0' }).first()).toBeVisible();
      await expect(page.locator('.gh-subject', { hasText: 'Merge the cold frame sketch' })).toBeVisible();
      await expect(page.locator('.gh-stash-msg', { hasText: 'fixture stash' })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, 'history-light.png') });
      await page.locator('.gh-row', { hasText: 'Merge the cold frame sketch' }).click();
      await expect(page.locator('.gh-detail-subject')).toHaveText('Merge the cold frame sketch');
      await expect(page.locator('.gh-meta-label', { hasText: 'Committer' })).toBeVisible();

      // Dark theme screenshot.
      await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'dark'));
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS, 'history-dark.png') });
      await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));

      // Create a branch from the palette, then check main out again with the quick pick.
      await palette(page, 'Git: Create branch');
      await answer(page, 'topic/e2e-branch');
      await waitFor(() => git(vault, 'rev-parse', '--abbrev-ref', 'HEAD') === 'topic/e2e-branch');
      await palette(page, 'Git: Checkout to');
      await expect(page.locator('.suggest-item', { hasText: 'Create new branch...' })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, 'checkout-quick-pick.png') });
      await pickerChoose(page, 'main');
      await waitFor(() => git(vault, 'rev-parse', '--abbrev-ref', 'HEAD') === 'main');

      // Create a lightweight tag.
      await palette(page, 'Git: Create tag');
      await answer(page, 'e2e-tag');
      await answer(page, '');
      await waitFor(() => git(vault, 'tag', '-l', 'e2e-tag') === 'e2e-tag');
      expect(git(vault, 'cat-file', '-t', 'e2e-tag')).toBe('commit');

      // Stash a change and pop it again.
      const shopping = join(vault, 'Shopping.md');
      const before = readFileSync(shopping, 'utf8');
      writeFileSync(shopping, `${before}- e2e stash line\n`);
      await page.evaluate(() => window.__tessera!.commands.execute('git:refresh'));
      await page.waitForTimeout(1000);
      await palette(page, 'Git: Stash');
      await answer(page, 'e2e stash');
      await waitFor(() => git(vault, 'stash', 'list').includes('e2e stash'));
      await waitFor(() => readFileSync(shopping, 'utf8') === before);
      await palette(page, 'Git: Pop latest stash');
      await waitFor(() => readFileSync(shopping, 'utf8').includes('e2e stash line'));
      expect(git(vault, 'stash', 'list')).not.toContain('e2e stash');
      git(vault, 'checkout', '--', 'Shopping.md');

      // Cherry-pick a commit of another branch.
      await palette(page, 'Git: Cherry-pick');
      await pickerChoose(page, 'topic/pick');
      await expect(page.locator('.suggest-item', { hasText: 'Pick me' }).first()).toBeVisible();
      await pickerChoose(page, 'Pick me');
      await waitFor(() => git(vault, 'log', '-1', '--format=%s') === 'Pick me');
      expect(existsSync(join(vault, 'Pick me.md'))).toBe(true);

      // File history filters the log to the note.
      await page.evaluate(() => window.__tessera!.workspace.openFile('Garden plan.md'));
      await expect(page.locator('.cm-content').first()).toBeVisible();
      await page.evaluate(() => window.__tessera!.commands.execute('git:show-file-history'));
      await expect(page.locator('.gh-path-chip')).toContainText('Garden plan.md');
      const fileCommits = git(vault, 'log', '--format=%s', '--', 'Garden plan.md').split('\n').length;
      await expect.poll(() => page.locator('.gh-row').count()).toBe(fileCommits);
      await expect(page.locator('.gh-graph')).toHaveCount(0);

      // The gutter marks an edited tracked note.
      await page.evaluate(() => window.__tessera!.workspace.openFile('Garden plan.md', { target: 'tab' }));
      const editor = page.locator('.cm-content').first();
      await expect(editor).toBeVisible();
      await editor.click();
      await page.keyboard.press(DOC_END);
      await page.keyboard.type('Order seed potatoes in January.');
      const bar = page.locator('.cm-git-added, .cm-git-modified').first();
      await expect(bar).toBeVisible({ timeout: 10_000 });
      await page.screenshot({ path: join(SHOTS, 'gutter.png') });
      await bar.click();
      await expect(page.locator('.cm-git-peek')).toBeVisible();
      await page.screenshot({ path: join(SHOTS, 'gutter-peek.png') });
    } finally {
      await l.app.close();
    }
  });
});
