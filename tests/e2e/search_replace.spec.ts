import { budgetMs } from '../timingBudget';
import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, setTheme, test } from './panes_harness';

// Vault-wide replace from the search pane: preview, dismiss, replace all, undo, per-match replace
// from the keyboard, and an open note with unsaved edits.

const SHOTS = process.env.REPLACE_SHOTS_DIR ?? 'test-results/replace-shots';

const NOTES: Record<string, string> = {
  'Reef/Otter survey.md': '---\notter: yes\ntags: [field]\n---\n# Otter survey\n\nThe otter dove twice. An Otter surfaced.\n\n```\notter = 1\n```\nSee [[Otter log]] and `otter`.\n',
  'Reef/Otter log.md': 'Log: otter seen at dawn.\nSecond otter at dusk.\n',
  'Shore/Kelp.md': 'Kelp forest with an otter.',
  'Shore/Notes.md': 'No mammals here.\n',
};

const read = (page: Page, p: string) => page.evaluate((path) => window.__tessera!.vault.read(path), p);

async function setup(page: Page) {
  test.skip(test.info().project.name === 'mobile', 'the search pane is a desktop sidebar; mobile shares the same code path');
  await page.setViewportSize({ width: 1300, height: 860 });
  await boot(page);
  await seed(page, NOTES);
  await reveal(page, 'search');
}

async function openReplace(page: Page, query: string, replacement: string) {
  await page.locator('.sr-input-field').first().fill(query);
  if (!(await page.locator('[data-testid=replace-input]').count())) await page.locator('[data-testid=replace-toggle]').click();
  await page.locator('[data-testid=replace-input]').focus();
  await expect(page.locator('[data-testid=replace-input]')).toBeFocused();
  await page.locator('[data-testid=replace-input]').fill(replacement);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
}

test.describe('search and replace', () => {
  test('previews, excludes a match, replaces all, writes the notes and undoes', async ({ app: page }) => {
    await setup(page);
    await openReplace(page, 'otter', 'seal');
    const summary = page.locator('[data-testid=replace-summary]');
    await expect(summary).toHaveText('6 matches in 3 notes', { timeout: 10_000 });
    await expect(page.locator('[data-testid=replace-left-out]')).toHaveText(/Left out: 2 in code include code, 1 in a link target include link targets and 1 property name/);
    // Each row shows the text struck through beside its replacement.
    const first = page.locator('.rp-match').first();
    await expect(first.locator('.rp-old')).toHaveText(/otter/i);
    await expect(first.locator('.rp-new')).toHaveText(/seal/i);
    await expect(page.locator('[data-testid=replace-announce]')).toHaveText('6 matches in 3 notes');

    // Dismiss "Second otter at dusk".
    const second = page.locator('.rp-match', { hasText: 'at dusk' });
    await second.hover();
    await second.locator('[data-testid=dismiss-match]').click();
    await expect(summary).toHaveText('5 matches in 3 notes');
    await expect(page.locator('.rp-notes').filter({ hasText: '1 match dismissed' })).toBeVisible();
    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, scheme);
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/replace_preview_${scheme}.png` });
    }
    await setTheme(page, 'light');

    await page.locator('[data-testid=replace-all]').click();
    const dialog = page.locator('.modal-dialog');
    await expect(dialog).toContainText('Replace 5 matches in 3 notes?');
    await expect(dialog).toContainText('Each match becomes "seal".');
    await page.screenshot({ path: `${SHOTS}/replace_confirm.png` });
    await dialog.locator('button', { hasText: 'Replace all' }).click();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Replaced 5 matches in 3 notes', { timeout: 10_000 });
    // The pane's banner is the one report: no notice repeats it, and its text has its own line above "Undo replace".
    await expect(page.locator('.notice')).toHaveCount(0);
    const textBox = (await page.locator('.rp-banner-text').boundingBox())!;
    const undoBox = (await page.locator('[data-testid=replace-undo]').boundingBox())!;
    expect(undoBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height - 1);

    expect(await read(page, 'Reef/Otter survey.md')).toBe(
      '---\notter: yes\ntags: [field]\n---\n# seal survey\n\nThe seal dove twice. An seal surfaced.\n\n```\notter = 1\n```\nSee [[Otter log]] and `otter`.\n',
    );
    expect(await read(page, 'Reef/Otter log.md')).toBe('Log: seal seen at dawn.\nSecond otter at dusk.\n');
    expect(await read(page, 'Shore/Kelp.md')).toBe('Kelp forest with an seal.');
    expect(await read(page, 'Shore/Notes.md')).toBe(NOTES['Shore/Notes.md']);
    await expect(page.getByTestId('replace-summary')).toHaveCount(0);
    await expect(page.getByTestId('replace-input')).toHaveValue('');
    await openReplace(page, 'otter', 'seal');
    await expect(summary).toHaveText('1 match in 1 note');

    await page.locator('[data-testid=replace-undo]').click();
    for (const [p, t] of Object.entries(NOTES)) await expect.poll(() => read(page, p)).toBe(t);
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Restored 3 notes');
    await expect(page.locator('[data-testid=replace-undo]')).toHaveCount(0);
    await expect(page.locator('.notice')).toHaveCount(0);
  });

  test('a regular expression skips a note over its line limit and leaves the pane responsive', async ({ app: page }) => {
    await setup(page);
    const slow = `x ${'a'.repeat(4096)}!\n`;
    await seed(page, { 'Slow.md': slow, 'Fast.md': 'x then x\n' });
    await page.evaluate(() => {
      const w = window as unknown as { __gap: number };
      w.__gap = 0;
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        w.__gap = Math.max(w.__gap, now - last - 10);
        last = now;
      }, 10);
    });
    await openReplace(page, '/x|(a+)+$/', 'y');
    await expect(page.locator('[data-testid=search-regex-skipped]')).toContainText('Regular expression search left out 1 note', { timeout: 30_000 });
    await page.getByText('Show skipped notes', { exact: true }).click();
    await expect(page.locator('.rp-skipped-note')).toContainText('Slow.md');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText(/^\d+ matches in \d+ notes$/);
    await expect(page.locator('.rp-file', { hasText: 'Slow' })).toHaveCount(0);
    // The field still takes typing while the worker gives up on the slow note.
    await page.locator('[data-testid=replace-input]').fill('yy');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('.rp-match .rp-new').first()).toHaveText('yy');
    expect(await page.evaluate(() => (window as unknown as { __gap: number }).__gap)).toBeLessThan(budgetMs(200));
    await page.locator('[data-testid=replace-all]').click();
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect.poll(() => read(page, 'Fast.md'), { timeout: 10_000 }).toBe('yy then yy\n');
    expect(await read(page, 'Slow.md')).toBe(slow);
  });

  test('a replace that skips its note says so in the banner and keeps the earlier undo', async ({ app: page }) => {
    await setup(page);
    await openReplace(page, 'otter', 'seal');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('6 matches in 3 notes', { timeout: 10_000 });
    // Dismiss the log's second match, replace the rest, then bring it back.
    const dusk = page.locator('.rp-match', { hasText: 'at dusk' });
    await dusk.hover();
    await dusk.locator('[data-testid=dismiss-match]').click();
    await page.locator('[data-testid=replace-all]').click();
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Replaced 5 matches in 3 notes', { timeout: 10_000 });
    await openReplace(page, 'otter', 'seal');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('1 match in 1 note');
    // The note changes on disk behind the preview's back, then its listed match is replaced.
    await page.evaluate(() => window.__tessera!.vault.fs.writeText('Reef/Otter log.md', 'Log: seal seen at dawn.\nSecond ottar at dusk.\n'));
    await page.locator('.rp-match').first().hover();
    await page.locator('.rp-match').first().locator('[data-testid=replace-match]').click();
    await expect(page.locator('[data-testid=replace-followup]')).toContainText('The next replace changed nothing. 1 note changed since the preview and kept as it is: Otter log.');
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Replaced 5 matches in 3 notes');
    await expect(page.locator('[data-testid=replace-undo]')).toBeVisible();
    await expect(page.locator('.notice')).toHaveCount(0);
    expect(await read(page, 'Reef/Otter log.md')).toBe('Log: seal seen at dawn.\nSecond ottar at dusk.\n');
  });

  test('a CRLF note selects the right text when a match is clicked and replaces in place', async ({ app: page }) => {
    await setup(page);
    await seed(page, { 'Crlf.md': 'first line\r\nsecond line\r\nthe otter here\r\n' });
    await openReplace(page, 'otter path:Crlf', 'seal');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('1 match in 1 note', { timeout: 10_000 });
    await page.locator('.rp-match').first().click();
    const picked = () =>
      page.evaluate(() => {
        const cm = window.__tessera!.workspace.activeEditor()?.cm;
        const r = cm?.state.selection.main;
        return r ? cm!.state.sliceDoc(r.from, r.to) : '';
      });
    await expect.poll(picked, { timeout: 10_000 }).toBe('otter');
    await reveal(page, 'search');
    await page.locator('[data-testid=replace-all]').click();
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Replaced 1 match', { timeout: 10_000 });
    await expect(page.locator('[data-testid=replace-banner]')).not.toContainText('changed since the preview');
    await expect.poll(() => read(page, 'Crlf.md'), { timeout: 10_000 }).toBe('first line\r\nsecond line\r\nthe seal here\r\n');
  });

  test('works from the keyboard: per-match replace, dismiss and per-note replace with regex groups', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => window.__tessera!.commands.execute('global-search:replace'));
    await expect(page.locator('[data-testid=replace-input]')).toBeVisible();
    await expect(page.locator('.sr-input-field').first()).toBeFocused();
    await page.keyboard.type('/(\\w+) otter/');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-testid=replace-input]')).toBeFocused();
    await page.keyboard.type('$1 seal');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('4 matches in 3 notes', { timeout: 10_000 });
    await expect(page.locator('.rp-match .rp-new').first()).toHaveText(/^\w+ seal$/);

    // ArrowDown moves into the list; the first row is a note, the second its first match.
    await page.keyboard.press('ArrowDown');
    const list = page.locator('.rp-list');
    await expect(list).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.rp-match.is-selected')).toHaveAttribute('aria-label', /becomes/);
    await page.keyboard.press('Shift+Enter');
    await expect(page.getByTestId('replace-input')).toHaveValue('');
    await page.getByTestId('replace-input').fill('$1 seal');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText(/^3 matches in [23] notes$/, { timeout: 10_000 });
    await expect(page.locator('[data-testid=replace-announce]')).toContainText('Replaced 1 match');
    await page.getByTestId('replace-input').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const changedNotes = async () => {
      let n = 0;
      for (const [p, t] of Object.entries(NOTES)) if ((await read(page, p)) !== t) n++;
      return n;
    };
    await expect.poll(changedNotes).toBe(1);

    // Delete dismisses the selected match.
    await page.keyboard.press('Delete');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText(/^2 matches in [12] notes?$/);

    // Shift+Enter on a note row replaces its remaining matches.
    await page.keyboard.press('Home');
    await expect(page.locator('.rp-file.is-selected')).toHaveCount(1);
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('[data-testid=replace-announce]')).toContainText('Replaced', { timeout: 10_000 });
    // Escape in an empty Replace field returns focus to the query.
    await expect(page.getByTestId('replace-input')).toHaveValue('');
    await page.getByTestId('replace-input').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.sr-input-field').first()).toBeFocused();
    expect(await read(page, 'Shore/Notes.md')).toBe(NOTES['Shore/Notes.md']);
  });

  test('explains queries it cannot replace and offers to include code', async ({ app: page }) => {
    await setup(page);
    await openReplace(page, 'otter dove', 'x');
    await expect(page.locator('[data-testid=replace-why]')).toContainText('one word, "phrase" or /regular expression/');
    await page.locator('.sr-input-field').first().fill('otter path:Reef');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('5 matches in 2 notes', { timeout: 10_000 });
    await page.locator('[data-testid=replace-left-out] button', { hasText: 'include code' }).click();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('7 matches in 2 notes');
    await expect(page.locator('.sr-replace button[aria-label="Skip code"]')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('.sr-replace button[aria-label="Skip code"]').click();
    await page.locator('.sr-replace button[aria-label="Skip link targets"]').click();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('6 matches in 2 notes');
    await expect(page.locator('.rp-match .rp-link-icon')).toHaveCount(1);
    await page.locator('[data-testid=replace-all]').click();
    await expect(page.locator('.modal-dialog')).toContainText('1 match is a link target, so that link points to a different note afterward.');
    await page.locator('.modal-dialog button', { hasText: 'Cancel' }).click();
    for (const [p, t] of Object.entries(NOTES)) expect(await read(page, p)).toBe(t);
  });

  test('changes an open note with unsaved edits through its editor, where Cmd+Z undoes it', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Shore/Kelp.md', { state: { mode: 'source' } }));
    const editor = page.locator('.cm-content').first();
    await expect(editor).toContainText('Kelp forest');
    // Hold this note's disk writes, so autosave cannot catch up and the buffer stays unsaved during the replace.
    await page.evaluate(() => {
      const fs = window.__tessera!.vault.fs as unknown as { writeText: (p: string, d: string) => Promise<unknown> };
      const write = fs.writeText.bind(fs);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      (window as unknown as { __release: () => void }).__release = release;
      fs.writeText = async (p, d) => {
        if (p === 'Shore/Kelp.md') await gate;
        return write(p, d);
      };
    });
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\nTyped otter here');
    await reveal(page, 'search');
    await openReplace(page, 'otter path:Shore', 'seal');
    // The unsaved line is part of the preview.
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('2 matches in 1 note', { timeout: 10_000 });
    await expect(page.locator('.rp-match', { hasText: 'Typed' })).toHaveCount(1);
    await page.locator('[data-testid=replace-all]').click();
    // The typed line is not on disk yet: the replace works on an unsaved buffer.
    expect(await read(page, 'Shore/Kelp.md')).toBe(NOTES['Shore/Kelp.md']);
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect(editor).toContainText('Kelp forest with an seal.');
    await expect(editor).toContainText('Typed seal here');
    expect(await read(page, 'Shore/Kelp.md')).toBe(NOTES['Shore/Kelp.md']);
    await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
    await expect.poll(() => read(page, 'Shore/Kelp.md'), { timeout: 10_000 }).toBe('Kelp forest with an seal.\nTyped seal here');

    // The replace is one step in that editor's history.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor).toContainText('Kelp forest with an otter.');
    await expect(editor).toContainText('Typed otter here');
    await expect.poll(() => read(page, 'Shore/Kelp.md'), { timeout: 10_000 }).toBe('Kelp forest with an otter.\nTyped otter here');

    // The note changed after the replace, so "Undo replace" refuses it and says so.
    await reveal(page, 'search');
    await page.locator('[data-testid=replace-undo]').click();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('1 note changed after the replace and was not undone: Kelp');
    await expect(editor).toContainText('Typed otter here');
  });
});
