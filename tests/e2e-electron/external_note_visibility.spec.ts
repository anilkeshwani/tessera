import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateVault, launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

const NOTE = 'People/Ada Lovelace.md';
const BODY_WORD = 'zygomorphic';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function git(vault: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: vault, stdio: 'ignore' });
}

/** A vault under git with a People folder and one note that links to a person who has no note yet. */
function makeVault(): string {
  const vault = tempDir('external-vault');
  generateVault(vault, 300);
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, '.tessera/settings.json'), JSON.stringify({ files: { trash: 'permanent', confirmDelete: false } }));
  mkdirSync(join(vault, 'People'));
  for (const name of ['Grace Hopper', 'Alan Turing', 'Adam Smith', 'Barbara Liskov']) writeFileSync(join(vault, `People/${name}.md`), `# ${name}\n`);
  writeFileSync(join(vault, 'Meeting.md'), '# Meeting\n\nTalk to [[Ada Lovelace]] next week.\n');
  git(vault, 'init', '-q');
  git(vault, 'add', '-A');
  git(vault, 'commit', '-q', '-m', 'Start');
  return vault;
}

/** What a coding agent does: write the note, rewrite it in place twice (each replaces the inode), then commit it. */
async function agentWritesNote(vault: string, gapMs: number): Promise<number> {
  const start = Date.now();
  writeFileSync(join(vault, NOTE), `---\ntags: [person]\n---\n# Ada Lovelace\n\nHe wrote the first ${BODY_WORD} program.\n`);
  await sleep(gapMs);
  execFileSync('perl', ['-0pi', '-e', 's/He wrote/They wrote/', NOTE], { cwd: vault });
  await sleep(gapMs);
  execFileSync('perl', ['-pi', '-e', 's/first/earliest/', NOTE], { cwd: vault });
  git(vault, 'add', NOTE);
  git(vault, 'commit', '-q', '-m', 'Add a note');
  return start;
}

/** Records when each layer first hears of the note, in milliseconds since the epoch. */
async function probe(page: Page): Promise<void> {
  await page.evaluate((note) => {
    const app = window.__tessera!;
    const seen: Record<string, number> = {};
    const mark = (k: string) => { seen[k] ??= Date.now(); };
    (window as unknown as { __probe: Record<string, number> }).__probe = seen;
    app.vault.on('create', (e) => { if (e.path === note) mark('vault'); });
    app.metadata.on('changed', (p) => { if (p === note) mark('metadata'); });
  }, NOTE);
}
const stages = (page: Page) => page.evaluate(() => (window as unknown as { __probe: Record<string, number> }).__probe);

interface Row { text: string; missing: boolean }
/** Types into the quick switcher as a person does and returns its rows. */
async function switcherRows(page: Page, query: string): Promise<Row[]> {
  await page.keyboard.press('ControlOrMeta+o');
  await expect(page.locator('.modal-palette input')).toBeFocused();
  await page.keyboard.type(query, { delay: 15 });
  // The first open shows a bare input while the palette loads; the rows belong to the palette that replaces it.
  const palette = page.locator('.modal-palette .palette[data-scope="notes"]');
  await expect(palette.locator('input')).toHaveValue(query);
  await expect(palette.locator('.suggest-item, .suggest-empty').first()).toBeVisible();
  const rows = await palette.locator('.suggest-item').evaluateAll((els) =>
    els.map((el) => ({ text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(), missing: /Not created yet/.test(el.textContent ?? '') })));
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-palette')).toHaveCount(0);
  return rows;
}

const homeRow = (page: Page) => page.getByRole('region', { name: 'Recently edited', exact: true }).locator(`.home-row[data-path="${NOTE}"]`);
const inVault = (page: Page) => page.evaluate((p) => !!window.__tessera!.vault.get(p), NOTE);
const searchFinds = (page: Page) => page.evaluate(async ([q, p]) => (await window.__tessera!.search.search(q)).some((r) => r.path === p), [BODY_WORD, NOTE] as const);

async function expectNoteEverywhere(page: Page): Promise<void> {
  await expect.poll(() => inVault(page), { timeout: 3000 }).toBe(true);
  const byName = await switcherRows(page, 'ada lovel');
  expect(byName[0]).toMatchObject({ missing: false });
  expect(byName[0].text).toContain('Ada Lovelace');
  const byPath = await switcherRows(page, 'people/ada lo');
  expect(byPath[0]).toMatchObject({ missing: false });
  expect(byPath[0].text).toContain('Ada Lovelace');
  // Once the links resolve again, the "not created yet" row for the same name is gone.
  await expect.poll(async () => (await switcherRows(page, 'ada lovelace')).filter((r) => r.missing), { timeout: 5000 }).toEqual([]);
  await expect(homeRow(page)).toBeVisible({ timeout: 3000 });
  await expect.poll(() => searchFinds(page), { timeout: 5000 }).toBe(true);
}

test.describe('a note written by another program', () => {
  let l: Launched;
  let vault: string;
  test.beforeEach(async () => {
    vault = makeVault();
    l = await launch({ vault });
    await waitForWorkspace(l.page);
    await l.page.evaluate(() => window.__tessera!.metadata.ready);
    await l.page.evaluate(() => window.__tessera!.commands.execute('home:open'));
    await expect(l.page.locator('.home')).toBeVisible();
    await probe(l.page);
  });
  test.afterEach(async () => { await l.app.close(); });

  test('the link to it shows as not created before it exists', async () => {
    await expect.poll(async () => (await switcherRows(l.page, 'ada lovelace'))[0]).toMatchObject({ missing: true });
  });

  for (const gap of [0, 1500]) {
    test(`shows in the switcher, Home and search at once (${gap} ms between rewrites)`, async () => {
      const start = await agentWritesNote(vault, gap);
      await expectNoteEverywhere(l.page);
      const s = await stages(l.page);
      console.log(`TIMING gap=${gap} vault=+${s.vault - start}ms metadata=+${s.metadata - start}ms`);
      expect(s.vault - start).toBeLessThan(1500);
    });
  }

  test('shows after the page reloads', async () => {
    await l.page.reload();
    await waitForWorkspace(l.page);
    await l.page.evaluate(() => window.__tessera!.metadata.ready);
    await l.page.evaluate(() => window.__tessera!.commands.execute('home:open'));
    await agentWritesNote(vault, 0);
    await expectNoteEverywhere(l.page);
  });

  test('shows when it arrives with hundreds of other files', async () => {
    mkdirSync(join(vault, 'Imported'));
    for (let i = 0; i < 1500; i++) writeFileSync(join(vault, `Imported/Imported note ${i}.md`), `# Imported ${i}\n\nSee [[Meeting]].\n`);
    const start = await agentWritesNote(vault, 0);
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.vault.files().filter((f) => f.path.startsWith('Imported/')).length), { timeout: 10_000 }).toBe(1500);
    await expectNoteEverywhere(l.page);
    const s = await stages(l.page);
    console.log(`TIMING burst vault=+${s.vault - start}ms metadata=+${s.metadata - start}ms`);
  });

  test('the notes in a folder moved into the vault show at once', async () => {
    const outside = tempDir('external-folder');
    mkdirSync(join(outside, 'Team/Leads'), { recursive: true });
    writeFileSync(join(outside, 'Team/Grace Brewster.md'), '# Grace Brewster\n');
    writeFileSync(join(outside, 'Team/Leads/Katherine Goble.md'), '# Katherine Goble\n');
    renameSync(join(outside, 'Team'), join(vault, 'Team'));
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.startsWith('Team/')).sort()), { timeout: 3000 })
      .toEqual(['Team/Grace Brewster.md', 'Team/Leads/Katherine Goble.md']);
    expect((await switcherRows(l.page, 'team/katherine'))[0].text).toContain('Katherine Goble');
  });
});
