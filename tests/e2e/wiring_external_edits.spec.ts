import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const NOTE = 'External edit target.md';
const BASE = '# Target\n\nFirst paragraph.\n\nSecond paragraph.\n';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

/** Writes to storage behind the vault's back and reports it the way a watcher or sync does. */
async function externalWrite(page: Page, path: string, text: string): Promise<void> {
  await page.evaluate(async ([p, t]) => {
    const app = window.__tessera!;
    const stat = await app.vault.fs.writeText(p, t);
    app.vault.applyExternalChanges([{ type: 'modify', path: p, stat }]);
  }, [path, text] as const);
}

async function openSource(page: Page): Promise<void> {
  await page.evaluate(async ([p, t]) => {
    const app = window.__tessera!;
    if (!app.vault.exists(p)) await app.vault.create(p, t);
    await app.workspace.openFile(p, { state: { mode: 'source' } });
  }, [NOTE, BASE] as const);
  await page.waitForSelector('.cm-content');
}

/** Types at the end of the line holding `marker` without leaving the editor. */
async function typeAfter(page: Page, marker: string, text: string): Promise<void> {
  await page.locator('.cm-line', { hasText: marker }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

const editorText = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());

test('a remote change in another paragraph merges into unsaved typing', async ({ app: page }) => {
  await boot(page);
  await openSource(page);
  await typeAfter(page, 'First paragraph.', ' Local');
  await externalWrite(page, NOTE, BASE.replace('Second paragraph.', 'Second paragraph. Remote'));
  await expect.poll(() => editorText(page)).toBe('# Target\n\nFirst paragraph. Local\n\nSecond paragraph. Remote\n');
  // The cursor stayed where the user was typing.
  await page.keyboard.type('!');
  await expect.poll(() => editorText(page)).toContain('First paragraph. Local!');
  // Undo walks back the local typing only; the merged remote edit is not in the undo history.
  for (let i = 0; i < 3 && (await editorText(page)).includes('Local'); i++) await page.keyboard.press('ControlOrMeta+z');
  expect(await editorText(page)).toBe(BASE.replace('Second paragraph.', 'Second paragraph. Remote'));
});

test('overlapping remote change keeps the buffer and writes a conflict copy', async ({ app: page }) => {
  await boot(page);
  await openSource(page);
  await typeAfter(page, 'First paragraph.', ' Mine');
  await externalWrite(page, NOTE, BASE.replace('First paragraph.', 'First paragraph. Theirs'));
  await expect(page.locator('.notice').filter({ hasText: 'conflict' }).first()).toBeVisible({ timeout: 5000 });
  expect(await editorText(page)).toContain('First paragraph. Mine');
  const copies: string[] = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.startsWith('External edit target (conflict ')));
  expect(copies).toHaveLength(1);
  expect(await page.evaluate((p) => window.__tessera!.vault.read(p), copies[0])).toContain('First paragraph. Theirs');
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.read(p), NOTE), { timeout: 5000 }).toContain('First paragraph. Mine');
});

test('an external delete keeps the tab with unsaved typing and re-creates the file', async ({ app: page }) => {
  await boot(page);
  await openSource(page);
  await typeAfter(page, 'Second paragraph.', ' Unsaved');
  await page.evaluate(async (p) => {
    const app = window.__tessera!;
    await app.vault.fs.remove(p);
    app.vault.applyExternalChanges([{ type: 'delete', path: p }]);
  }, NOTE);
  expect(await page.evaluate((p) => window.__tessera!.workspace.leavesForFile(p).length, NOTE)).toBe(1);
  await expect(page.locator('.notice').filter({ hasText: 'deleted outside' }).first()).toBeVisible({ timeout: 5000 });
  await expect.poll(() => page.evaluate((p) => (window.__tessera!.vault.exists(p) ? window.__tessera!.vault.read(p) : ''), NOTE), { timeout: 8000 }).toContain('Second paragraph. Unsaved');
});
