import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

const PERSON = 'People/Lawrence R. Rabiner.md';
const SHADOW = 'People/L. Rabiner.md';
const A = 'Papers/Paper A.md';
const B = 'Papers/Paper B.md';
const C = 'Papers/Paper C.md';
const person = (...aliases: string[]) => `---\naliases: [${aliases.join(', ')}]\n---\n# Lawrence R. Rabiner\n`;
const ALIASES = ['L. Rabiner', 'Lawrence Rabiner'];

function makeVault(): string {
  const vault = tempDir('alias-vault');
  for (const dir of ['.tessera', 'People', 'Papers']) mkdirSync(join(vault, dir));
  writeFileSync(join(vault, '.tessera/settings.json'), JSON.stringify({ files: { trash: 'permanent', confirmDelete: false } }));
  writeFileSync(join(vault, PERSON), person(...ALIASES));
  writeFileSync(join(vault, A), '# Paper A\n\nBy [[People/L. Rabiner|L. Rabiner]].\n');
  writeFileSync(join(vault, B), '# Paper B\n\nBy [[Lawrence Rabiner]].\n');
  writeFileSync(join(vault, C), '# Paper C\n\nBy [[Larry Rabiner]].\n');
  return vault;
}

const files = (vault: string) => (readdirSync(vault, { recursive: true }) as string[]).filter((f) => f.endsWith('.md')).sort();
const open = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
const toggleReading = (page: Page) => page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
const activeFile = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeFile());
const resolve = (page: Page, link: string) => page.evaluate((l) => window.__tessera!.metadata.resolve(l, 'Papers/x.md'), link);
const liveLink = (page: Page) => page.locator('.ws-root .cm-content [data-href].internal-link:visible').first();
const readingLink = (page: Page) => page.locator('.md-reading-scroll .md-rendered a.internal-link:visible').first();
const UNRESOLVED = /is-unresolved/;

let l: Launched;
let vault: string;

test.beforeAll(() => buildApp());
test.beforeEach(async () => {
  vault = makeVault();
  l = await launch({ vault });
  await waitForWorkspace(l.page);
  await l.page.evaluate(() => window.__tessera!.metadata.ready);
});
test.afterEach(async () => { await l.app.close(); });

test('a link by alias opens the canonical note and creates no file', async () => {
  const before = files(vault);
  for (const paper of [A, B]) {
    await open(l.page, paper);
    await expect(liveLink(l.page)).toBeVisible();
    await expect(liveLink(l.page)).not.toHaveClass(UNRESOLVED);
    await liveLink(l.page).click();
    await expect.poll(() => activeFile(l.page)).toBe(PERSON);
  }
  await open(l.page, A);
  await toggleReading(l.page);
  await expect(readingLink(l.page)).toBeVisible();
  await expect(readingLink(l.page)).not.toHaveClass(UNRESOLVED);
  await readingLink(l.page).click();
  await expect.poll(() => activeFile(l.page)).toBe(PERSON);
  expect(files(vault)).toEqual(before);
});

test('backlinks of the canonical note list the notes that use an alias', async () => {
  await open(l.page, PERSON);
  await l.page.evaluate(() => window.__tessera!.commands.execute('backlinks:open'));
  const rows = l.page.locator('.bl-file-head:visible');
  await expect(rows.filter({ hasText: 'Paper A' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Paper B' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Paper C' })).toHaveCount(0);
});

test('adding and removing an alias through the app takes effect without a restart', async () => {
  const setAliases = (aliases: string[]) => l.page.evaluate(([p, a]) => window.__tessera!.files.processFrontmatter(p as string, (fm) => { fm.aliases = a; }), [PERSON, aliases] as const);
  await open(l.page, C);
  await expect(liveLink(l.page)).toHaveClass(UNRESOLVED);
  await setAliases([...ALIASES, 'Larry Rabiner']);
  await expect(liveLink(l.page)).not.toHaveClass(UNRESOLVED);
  await toggleReading(l.page);
  await expect(readingLink(l.page)).not.toHaveClass(UNRESOLVED);
  await setAliases(ALIASES);
  await expect(readingLink(l.page)).toHaveClass(UNRESOLVED);
  await setAliases([...ALIASES, 'Larry Rabiner']);
  await expect(readingLink(l.page)).not.toHaveClass(UNRESOLVED);
});

test('an alias written to disk by another program takes effect without a restart', async () => {
  await open(l.page, C);
  await expect(liveLink(l.page)).toHaveClass(UNRESOLVED);
  writeFileSync(join(vault, PERSON), person(...ALIASES, 'Larry Rabiner'));
  await expect(liveLink(l.page)).not.toHaveClass(UNRESOLVED);
  writeFileSync(join(vault, PERSON), person(...ALIASES));
  await expect(liveLink(l.page)).toHaveClass(UNRESOLVED);
  expect(readFileSync(join(vault, C), 'utf8')).toContain('[[Larry Rabiner]]');
});

test('a real file takes the link over and deleting it gives the link back', async () => {
  await open(l.page, A);
  await l.page.evaluate((p) => window.__tessera!.vault.create(p, '# L. Rabiner\n'), SHADOW);
  await expect.poll(() => resolve(l.page, 'People/L. Rabiner')).toBe(SHADOW);
  await liveLink(l.page).click();
  await expect.poll(() => activeFile(l.page)).toBe(SHADOW);
  await l.page.evaluate((p) => window.__tessera!.vault.delete(p, 'permanent'), SHADOW);
  await expect.poll(() => resolve(l.page, 'People/L. Rabiner')).toBe(PERSON);
  expect(existsSync(join(vault, SHADOW))).toBe(false);
  await open(l.page, A);
  await expect(liveLink(l.page)).not.toHaveClass(UNRESOLVED);
  await liveLink(l.page).click();
  await expect.poll(() => activeFile(l.page)).toBe(PERSON);
});
