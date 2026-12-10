import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed } from './databases_helpers';

// An editor that stays open across a re-evaluation must not write the value it opened on back over a
// newer one. An editor the user has not typed in follows the stored value; one with typed text keeps it.

test.use({ timezoneId: 'UTC' });

const folder = 'Stale write fixture';
const path = (name: string) => `${folder}/${name}.md`;
const note = (score: number, extra = '') => `---\nscore: ${score}\nnote: first\nother: 0\ndue: 2026-12-04\nstatus: Active\ntags:\n  - one\n${extra}---\nInvented row.\n`;
const base = (order = '[file.name, note, due, tags, other, score]') => `filters: file.inFolder("${folder}") && file.ext == "md"
views:
  - type: table
    name: Table
    order: ${order}
    sort: [{property: note.score, direction: ASC}]
    tessera:
      columnTypes:
        due: date
        tags: tags
  - type: kanban
    name: Board
    groupBy: {property: note.status}
    order: [file.name, note, other]
`;

async function setup(page: Page, view = 'Table', files: Record<string, string> = {}) {
  test.skip(test.info().project.name === 'mobile', 'desktop layouts and their editors');
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seed(page, { [path('Alpha')]: note(1), [path('Beta')]: note(2), [path('Gamma')]: note(3), [`${folder}.base`]: base(), ...files });
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'dateFormat', 'YYYY-MM-DD'));
  await openFile(page, `${folder}.base`);
  if (view !== 'Table') await page.getByRole('tab', { name: view, exact: true }).click();
}

const row = (page: Page, name: string) => page.locator(`.db-tr[data-path="${path(name)}"]`);
const cell = (page: Page, name: string, col: string) => row(page, name).locator(`.db-td[data-col="${col}"]`);
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose a date' });
const card = (page: Page, name: string) => page.locator(`.db-board-card-content[data-board-card="${path(name)}"]`);

async function rewrite(page: Page, name: string, from: string, to: string) {
  await page.evaluate(async ({ p, from, to }) => {
    const vault = window.__tessera!.vault;
    const text = await vault.read(p);
    if (!text.includes(from)) throw new Error(`${p} has no "${from}"`);
    await vault.modify(p, text.replace(from, to));
  }, { p: path(name), from, to });
}

test.describe('an open editor does not write a stale value', () => {
  test('a cell reopened right after a save adopts the saved value and an untouched Enter keeps it', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'note').dblclick();
    await page.locator('.bs-editor').fill('second');
    await page.locator('.bs-editor').press('Enter');
    await expect(page.locator('.bs-editor')).toHaveCount(0);
    // Reopened before the re-evaluation, so it first shows the old value.
    await cell(page, 'Beta', 'note').dblclick();
    const input = page.locator('.bs-editor');
    await expect(cell(page, 'Beta', 'other')).toBeVisible();
    await expect(input).toHaveValue('second');
    await input.press('Enter');
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: second'));
  });

  test('an untouched editor adopts an outside change and Enter leaves it alone', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'note').dblclick();
    const input = page.locator('.bs-editor');
    await expect(input).toHaveValue('first');
    await rewrite(page, 'Beta', 'note: first', 'note: outside');
    await expect(cell(page, 'Beta', 'note').locator('.bs-editor')).toHaveValue('outside');
    await input.press('Enter');
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: outside'));
  });

  test('a touched editor keeps its text over an outside change and saves it', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'note').dblclick();
    const input = page.locator('.bs-editor');
    await input.fill('mine');
    await rewrite(page, 'Beta', 'note: first', 'note: outside');
    await page.waitForTimeout(700);
    await expect(input).toHaveValue('mine');
    await input.press('Enter');
    await expect.poll(() => read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: mine'));
  });

  test('blur commits nothing from an untouched editor after an outside change', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'note').dblclick();
    await expect(page.locator('.bs-editor')).toHaveValue('first');
    await rewrite(page, 'Beta', 'note: first\nother: 0', 'note: outside\nother: 5');
    await expect(cell(page, 'Beta', 'other')).toHaveText('5');
    await cell(page, 'Gamma', 'score').click();
    await expect(page.locator('.bs-editor')).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: outside').replace('other: 0', 'other: 5'));
  });

  test('closing an untouched tags picker after an outside change writes nothing', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'tags').dblclick();
    const dialog = page.getByRole('dialog', { name: 'Choose tags' });
    await expect(dialog).toBeVisible();
    await rewrite(page, 'Beta', '  - one', '  - one\n  - outside');
    await expect(dialog.getByRole('option', { name: 'outside' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('  - one', '  - one\n  - outside'));
  });

  test('a touched tags picker keeps its choice over an outside change', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'tags').dblclick();
    const dialog = page.getByRole('dialog', { name: 'Choose tags' });
    await dialog.getByRole('searchbox', { name: 'Search options' }).or(dialog.getByLabel('Search options')).fill('mine');
    await page.keyboard.press('Enter');
    await rewrite(page, 'Beta', '  - one', '  - one\n  - outside');
    await page.waitForTimeout(700);
    await page.keyboard.press('Tab');
    await expect.poll(() => read(page, path('Beta'))).toBe(note(2).replace('  - one', '  - one\n  - mine'));
  });

  test('a date picker keeps its date and closing it untouched writes nothing', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'due').dblclick();
    await expect(picker(page)).toBeVisible();
    await rewrite(page, 'Beta', 'due: 2026-12-04', 'due: 2026-12-09');
    await expect(cell(page, 'Beta', 'due')).toContainText('2026-12-09');
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('due: 2026-12-04', 'due: 2026-12-09'));
  });

  test('a board field editor adopts an outside change and Enter leaves it alone', async ({ app: page }) => {
    await setup(page, 'Board');
    await card(page, 'Beta').getByRole('button', { name: 'Edit note', exact: true }).click();
    const input = card(page, 'Beta').locator('.bs-editor');
    await expect(input).toHaveValue('first');
    await rewrite(page, 'Beta', 'note: first\nother: 0', 'note: outside\nother: 3');
    await expect(card(page, 'Beta').locator('.db-board-field[title="other"]')).toContainText('3');
    await expect(input).toHaveValue('outside');
    await input.press('Enter');
    await page.waitForTimeout(700);
    expect(await read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: outside').replace('other: 0', 'other: 3'));
  });
});

test.describe('table editors across other changes', () => {
  test('a date picker keeps its open text while a sort moves its row', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Alpha', 'due').dblclick();
    const input = picker(page).getByRole('textbox', { name: 'Date', exact: true });
    await input.fill('2027-01-1');
    await input.evaluate((el) => el.setAttribute('data-probe', ''));
    const top = async () => (await row(page, 'Alpha').boundingBox())!.y;
    const before = await top();
    await rewrite(page, 'Alpha', 'score: 1', 'score: 9');
    await expect(cell(page, 'Alpha', 'score')).toHaveText('9');
    await expect.poll(top).toBeGreaterThan(before);
    await expect(picker(page)).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('data-probe', '');
    await expect(input).toHaveValue('2027-01-1');
    await input.press('5');
    await input.press('Enter');
    await expect.poll(() => read(page, path('Alpha'))).toBe(note(9).replace('due: 2026-12-04', 'due: 2027-01-15'));
  });

  test('a late save from one cell does not close the editor opened in another', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => {
      const vault = window.__tessera!.vault;
      const modify = vault.modify.bind(vault);
      vault.modify = (async (...args: Parameters<typeof modify>) => {
        await new Promise((r) => setTimeout(r, 1200));
        return modify(...args);
      }) as typeof vault.modify;
    });
    await cell(page, 'Beta', 'note').dblclick();
    await page.locator('.bs-editor').fill('slow');
    await page.locator('.bs-editor').press('Enter');
    await cell(page, 'Gamma', 'note').dblclick();
    const input = cell(page, 'Gamma', 'note').locator('.bs-editor');
    await input.fill('typed meanwhile');
    await expect.poll(() => read(page, path('Beta')), { timeout: 8000 }).toBe(note(2).replace('note: first', 'note: slow'));
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('typed meanwhile');
  });

  test('an editor on a row that leaves the virtual window closes and saves what was typed', async ({ app: page }) => {
    const files: Record<string, string> = {};
    for (let i = 10; i < 130; i++) files[path(`Row ${i}`)] = note(i);
    await setup(page, 'Table', files);
    await cell(page, 'Alpha', 'note').dblclick();
    await page.locator('.bs-editor').fill('typed before scroll');
    const scroller = page.locator('.db-scroll');
    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(row(page, 'Alpha')).toHaveCount(0);
    await expect(page.locator('.bs-editor')).toHaveCount(0);
    await expect.poll(() => read(page, path('Alpha'))).toBe(note(1).replace('note: first', 'note: typed before scroll'));
  });

  test('a repeated column id renders every column', async ({ app: page }) => {
    await setup(page, 'Table', { [`${folder}.base`]: base('[file.name, note, other, note]') });
    await expect(page.locator('.db-thead .db-th')).toHaveCount(4);
    await expect(row(page, 'Beta').locator('.db-td')).toHaveCount(4);
    await expect(page.locator('.db-scroll')).toHaveAttribute('aria-colcount', '4');
    const widths = await row(page, 'Beta').locator('.db-td').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.width));
    expect(widths.every(Boolean)).toBe(true);
  });

  test('rows carry aria-rowindex in visual order after the header row', async ({ app: page }) => {
    await setup(page);
    const grid = page.locator('.db-scroll');
    await expect(grid).toHaveAttribute('aria-rowcount', '5');
    // Header row, three rows and the summary footer.
    await expect(page.locator('.db-thead')).toHaveAttribute('aria-rowindex', '1');
    await expect(page.locator('.db-tfoot')).toHaveAttribute('aria-rowindex', '5');
    await expect(row(page, 'Alpha')).toHaveAttribute('aria-rowindex', '2');
    await expect(row(page, 'Gamma')).toHaveAttribute('aria-rowindex', '4');
    // Keep focus in an editor so the rows hold their document order while the sort changes.
    await cell(page, 'Alpha', 'note').dblclick();
    await rewrite(page, 'Alpha', 'score: 1', 'score: 9');
    await expect(cell(page, 'Alpha', 'score')).toHaveText('9');
    await expect(row(page, 'Alpha')).toHaveAttribute('aria-rowindex', '4');
    await expect(row(page, 'Beta')).toHaveAttribute('aria-rowindex', '2');
    await expect(row(page, 'Gamma')).toHaveAttribute('aria-rowindex', '3');
  });
});
