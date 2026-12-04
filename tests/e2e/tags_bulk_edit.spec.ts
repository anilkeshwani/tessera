import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, setTheme, test } from './panes_harness';

// Bulk tag and property editing from the panes: preview, apply, undo, cancel and an open note.

const SHOTS = process.env.R67_SHOTS_DIR ?? '.cache/r67-test-results/shots';

const NOTES: Record<string, string> = {
  'Bulk/Alpha.md': '---\ntitle: "Alpha"   # hand written\ntags:\n  - work   # main tag\n  - home\nstage: open\n---\n# Alpha\n\nToday #work and #work/meeting, not `#work` or https://e.org/#work.\n',
  'Bulk/Beta.md': '---\ntags: [work, reading]\n---\nBeta mentions #Work once.\n\n```\n#work in code\n```\n',
  'Bulk/Gamma.md': '---\ntags: job\nstage: done\n---\nGamma uses #job and #home.\n',
};

const read = (page: Page, p: string) => page.evaluate((path) => window.__tessera!.vault.read(path), p);

async function tagMenu(page: Page, tag: string, item: string) {
  await reveal(page, 'tags');
  const row = page.locator('.tg-row', { has: page.locator('.tg-name', { hasText: new RegExp(`^#${tag}$`) }) }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click({ button: 'right' });
  await page.locator('.menu-item, [role=menuitem]', { hasText: item }).first().click();
}

async function setup(page: Page) {
  test.skip(test.info().project.name === 'mobile', 'desktop pane');
  await page.setViewportSize({ width: 1300, height: 860 });
  await boot(page);
  await seed(page, NOTES);
}

test.describe('bulk tag editing', () => {
  test('rename previews, applies byte for byte and undoes as one operation', async ({ app: page }) => {
    await setup(page);
    await tagMenu(page, 'work', 'Rename...');
    await page.locator('.dialog-input').fill('Job');
    await page.locator('.dialog-input').press('Enter');
    const dialog = page.locator('.bw-modal');
    await expect(dialog.locator('[data-testid=bulk-summary]')).toHaveText('2 notes and 5 tags will change.', { timeout: 10_000 });
    // "job" exists already, so the rename is a merge and says so.
    await expect(dialog.locator('.bw-warning')).toContainText('#Job already exists');
    await expect(dialog.locator('.bw-row')).toHaveCount(2);
    await expect(dialog.locator('.bw-row').first()).toContainText('Bulk/Alpha');
    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, scheme);
      await page.waitForTimeout(150);
      await dialog.screenshot({ path: `${SHOTS}/r6_preview_${scheme}.png` });
    }
    await setTheme(page, 'light');
    await dialog.locator('[data-testid=bulk-apply]').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-testid=bulk-undo-toast]')).toContainText('in 2 notes');

    const alpha = await read(page, 'Bulk/Alpha.md');
    expect(alpha).toBe(NOTES['Bulk/Alpha.md'].replace('  - work   # main tag', '  - Job   # main tag').replace('Today #work and #work/meeting', 'Today #Job and #Job/meeting'));
    const beta = await read(page, 'Bulk/Beta.md');
    expect(beta).toBe(NOTES['Bulk/Beta.md'].replace('tags: [work, reading]', 'tags: [Job, reading]').replace('#Work once', '#Job once'));
    expect(await read(page, 'Bulk/Gamma.md')).toBe(NOTES['Bulk/Gamma.md']);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/r6_undo_toast.png` });

    await page.locator('[data-testid=bulk-undo-toast] .bw-toast-action').click();
    await expect.poll(() => read(page, 'Bulk/Alpha.md')).toBe(NOTES['Bulk/Alpha.md']);
    expect(await read(page, 'Bulk/Beta.md')).toBe(NOTES['Bulk/Beta.md']);
  });

  test('cancel in the preview changes nothing', async ({ app: page }) => {
    await setup(page);
    await tagMenu(page, 'home', 'Delete from all notes...');
    const dialog = page.locator('.bw-modal');
    await expect(dialog.locator('[data-testid=bulk-summary]')).toHaveText('2 notes and 2 tags will change.', { timeout: 10_000 });
    await dialog.locator('button', { hasText: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(300);
    for (const [p, t] of Object.entries(NOTES)) expect(await read(page, p)).toBe(t);
  });

  test('delete from all notes removes inline and frontmatter tags', async ({ app: page }) => {
    await setup(page);
    await tagMenu(page, 'home', 'Delete from all notes...');
    await page.locator('[data-testid=bulk-apply]').click();
    await expect.poll(() => read(page, 'Bulk/Gamma.md')).toBe('---\ntags: job\nstage: done\n---\nGamma uses #job and.\n');
    expect(await read(page, 'Bulk/Alpha.md')).toBe(NOTES['Bulk/Alpha.md'].replace('  - home\n', ''));
  });

  test('merge from the command palette picks the tags', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => window.__tessera!.commands.execute('tags-view:merge-tags'));
    await page.locator('.suggest-input').fill('reading');
    await page.locator('.suggest-input').press('Enter');
    await page.locator('.suggest-input').fill('job');
    await page.locator('.suggest-item', { hasText: '#job' }).first().click();
    await expect(page.locator('[data-testid=bulk-summary]')).toHaveText('1 note and 1 tag will change.', { timeout: 10_000 });
    await page.locator('[data-testid=bulk-apply]').click();
    await expect.poll(() => read(page, 'Bulk/Beta.md')).toContain('tags: [work, job]');
  });

  test('an open note with unsaved edits keeps them', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Bulk/Gamma.md', { state: { mode: 'source' } }));
    const editor = page.locator('.cm-content').first();
    await expect(editor).toContainText('Gamma uses');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\nTyped just now #home');
    await tagMenu(page, 'home', 'Rename...');
    await page.locator('.dialog-input').fill('house');
    await page.locator('.dialog-input').press('Enter');
    await page.locator('[data-testid=bulk-apply]').click();
    await expect(editor).toContainText('Gamma uses #job and #house.');
    await expect(editor).toContainText('Typed just now #house');
    await expect.poll(() => read(page, 'Bulk/Gamma.md'), { timeout: 10_000 }).toContain('Typed just now #house');
  });

  test('dragging a tag onto another nests it after the preview', async ({ app: page }) => {
    await setup(page);
    await reveal(page, 'tags');
    const row = (t: string) => page.locator('.tg-row', { has: page.locator('.tg-name', { hasText: new RegExp(`^#${t}$`) }) }).first();
    await expect(row('reading')).toBeVisible({ timeout: 10_000 });
    await row('reading').dragTo(row('home'));
    await page.locator('.menu-item, [role=menuitem]', { hasText: 'Move #reading under #home' }).click();
    await page.locator('[data-testid=bulk-apply]').click();
    await expect.poll(() => read(page, 'Bulk/Beta.md')).toContain('tags: [work, home/reading]');
  });
});

test.describe('properties wrangler', () => {
  test('renames a property across the vault from the all-properties pane, with undo', async ({ app: page }) => {
    await setup(page);
    await reveal(page, 'all-properties');
    const row = page.locator('.pr-all-row', { has: page.locator('.pr-all-name', { hasText: /^stage$/ }) });
    await row.click({ button: 'right' });
    await page.locator('.menu-item, [role=menuitem]', { hasText: 'Rename property...' }).click();
    await page.locator('.dialog-input').fill('state');
    await page.locator('.dialog-input').press('Enter');
    await expect(page.locator('[data-testid=bulk-summary]')).toHaveText(/2 notes and 2 properties will change/, { timeout: 10_000 });
    await page.locator('[data-testid=bulk-apply]').click();
    await expect.poll(() => read(page, 'Bulk/Alpha.md')).toBe(NOTES['Bulk/Alpha.md'].replace('stage: open', 'state: open'));
    expect(await read(page, 'Bulk/Gamma.md')).toBe(NOTES['Bulk/Gamma.md'].replace('stage: done', 'state: done'));
    await page.locator('[data-testid=bulk-undo-toast] .bw-toast-action').click();
    await expect.poll(() => read(page, 'Bulk/Alpha.md')).toBe(NOTES['Bulk/Alpha.md']);
  });
});
