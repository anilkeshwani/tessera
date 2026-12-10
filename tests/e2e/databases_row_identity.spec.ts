import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed } from './databases_helpers';

// A write to a note re-evaluates the database about 200 ms later. The rows, cards and entries of
// notes that stay in view must update in place, so an editor opened in that window keeps its input,
// focus and selection, and keyboard focus stays on the row or card.

test.use({ timezoneId: 'UTC' });

const folder = 'Identity fixture';
const path = (name: string) => `${folder}/${name}.md`;
const note = (score: number, extra = '') => `---\nscore: ${score}\nnote: first\nother: 0\ndue: 2026-12-04\nstatus: Active\n${extra}---\nInvented row.\n`;
const base = `filters: file.inFolder("${folder}") && file.ext == "md"
formulas:
  double: score * 2
views:
  - type: table
    name: Table
    order: [file.name, note, due, other, score]
    sort: [{property: note.score, direction: ASC}]
    tessera:
      columnTypes:
        due: date
  - type: list
    name: List
    order: [file.name, other]
  - type: cards
    name: Gallery
    order: [file.name, other]
  - type: kanban
    name: Board
    groupBy: {property: note.status}
    order: [file.name, note, other, formula.double]
  - type: calendar
    name: Calendar
    tessera:
      calendar: { date: note.due, end: note.end, day: 2026-12-04, fields: [note.other] }
`;

async function setup(page: Page, view = 'Table', files: Record<string, string> = {}) {
  test.skip(test.info().project.name === 'mobile', 'desktop layouts and their editors');
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seed(page, {
    [path('Alpha')]: note(1),
    [path('Beta')]: note(2),
    [path('Gamma')]: note(3),
    [`${folder}.base`]: base,
    ...files,
  });
  await page.evaluate(() => {
    const settings = window.__tessera!.settings;
    settings.set('editor', 'dateFormat', 'YYYY-MM-DD');
  });
  await openFile(page, `${folder}.base`);
  if (view !== 'Table') await page.getByRole('tab', { name: view, exact: true }).click();
}

const row = (page: Page, name: string) => page.locator(`.db-tr[data-path="${path(name)}"]`);
const cell = (page: Page, name: string, col: string) => row(page, name).locator(`.db-td[data-col="${col}"]`);
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose a date' });

/** Rewrites one frontmatter line of a note behind the database's back, as another editor would. */
async function rewrite(page: Page, name: string, from: string, to: string) {
  await page.evaluate(async ({ p, from, to }) => {
    const vault = window.__tessera!.vault;
    const text = await vault.read(p);
    if (!text.includes(from)) throw new Error(`${p} has no "${from}"`);
    await vault.modify(p, text.replace(from, to));
  }, { p: path(name), from, to });
}

/** Marks the element so a later check can tell whether it is still the same node. */
async function stamp(locator: Locator) {
  await locator.evaluate((el) => { el.setAttribute('data-identity-probe', ''); });
}

async function expectSameFocusedInput(locator: Locator, value: string, selection: [number, number]) {
  const state = await locator.evaluate((el) => {
    const input = el as HTMLInputElement;
    return {
      connected: input.isConnected,
      focused: document.activeElement === input,
      value: input.value,
      selection: [input.selectionStart, input.selectionEnd],
      probed: input.hasAttribute('data-identity-probe'),
    };
  });
  expect(state).toEqual({ connected: true, focused: true, value, selection, probed: true });
}

test.describe('database rows keep their identity across re-evaluation', () => {
  test('a date editor opened right after a cell edit on the same row keeps what is typed', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Beta', 'note').dblclick();
    await page.locator('.bs-editor').fill('second');
    await page.locator('.bs-editor').press('Enter');
    await cell(page, 'Beta', 'due').dblclick();
    await expect(picker(page)).toBeVisible();
    const input = picker(page).getByRole('textbox', { name: 'Date', exact: true });
    await input.fill('2027-01-1');
    await input.evaluate((el) => (el as HTMLInputElement).setSelectionRange(5, 7));
    const handle = await input.elementHandle();
    await stamp(input);
    // A second write re-evaluates the table while the picker is open, whatever the timing of the first.
    await rewrite(page, 'Beta', 'other: 0', 'other: 1');
    await expect(cell(page, 'Beta', 'other')).toHaveText('1');
    await expect(cell(page, 'Beta', 'note')).toHaveText('second');
    await expectSameFocusedInput(picker(page).getByRole('textbox', { name: 'Date', exact: true }), '2027-01-1', [5, 7]);
    expect(await handle!.evaluate((el) => el.isConnected)).toBe(true);
    await input.evaluate((el) => (el as HTMLInputElement).setSelectionRange(9, 9));
    await input.press('5');
    await input.press('Enter');
    await expect.poll(() => read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: second').replace('other: 0', 'other: 1').replace('due: 2026-12-04', 'due: 2027-01-15'));
  });

  test('a text editor survives a re-evaluation that moves its row', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Alpha', 'note').dblclick();
    const input = page.locator('.bs-editor');
    await input.fill('moved');
    await input.evaluate((el) => (el as HTMLInputElement).setSelectionRange(1, 3));
    await stamp(input);
    const top = async () => (await row(page, 'Alpha').boundingBox())!.y;
    const before = await top();
    // Sorting by score sends Alpha from the first row to the last.
    await rewrite(page, 'Alpha', 'score: 1', 'score: 9');
    await expect(cell(page, 'Alpha', 'score')).toHaveText('9');
    await expect.poll(top).toBeGreaterThan(before);
    await expectSameFocusedInput(input, 'moved', [1, 3]);
    await input.press('Enter');
    await expect.poll(() => read(page, path('Alpha'))).toBe(note(9).replace('note: first', 'note: moved'));
  });

  test('a focused cell keeps its row and cell elements', async ({ app: page }) => {
    await setup(page);
    await cell(page, 'Gamma', 'other').click();
    await stamp(row(page, 'Gamma'));
    await stamp(cell(page, 'Gamma', 'note'));
    await rewrite(page, 'Gamma', 'note: first', 'note: third');
    await expect(cell(page, 'Gamma', 'note')).toHaveText('third');
    await expect(row(page, 'Gamma')).toHaveAttribute('data-identity-probe', '');
    await expect(cell(page, 'Gamma', 'note')).toHaveAttribute('data-identity-probe', '');
    await expect(cell(page, 'Gamma', 'other')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.db-thead .db-th[data-col="note"]')).toHaveCount(1);
  });

  for (const [view, selector, field] of [
    ['List', '.db-list-row', '.db-list-prop'],
    ['Gallery', '.db-card', '.db-card-field'],
  ] as const) test(`a focused ${view.toLowerCase()} entry keeps focus`, async ({ app: page }) => {
    await setup(page, view);
    const entry = page.locator(selector).filter({ hasText: 'Beta' });
    await entry.focus();
    await stamp(entry);
    await rewrite(page, 'Beta', 'other: 0', 'other: 7');
    await expect(entry.locator(field)).toHaveText('7');
    await expect(entry).toHaveAttribute('data-identity-probe', '');
    await expect(entry).toBeFocused();
  });

  test('a board field editor survives a full re-evaluation', async ({ app: page }) => {
    await setup(page, 'Board');
    const card = page.locator('.db-board-card-content[data-board-card="Identity fixture/Beta.md"]');
    await card.getByRole('button', { name: 'Edit note', exact: true }).click();
    const input = card.locator('.bs-editor');
    await input.fill('board');
    await stamp(input);
    // The formula column makes the board evaluate in full instead of per lane.
    await rewrite(page, 'Beta', 'other: 0', 'other: 4');
    await expect(card.locator('.db-board-field[title="other"]')).toContainText('4');
    await expectSameFocusedInput(input, 'board', [5, 5]);
    await input.press('Enter');
    await expect.poll(() => read(page, path('Beta'))).toBe(note(2).replace('note: first', 'note: board').replace('other: 0', 'other: 4'));
  });

  test('a calendar date editor survives a change to its note', async ({ app: page }) => {
    const beta = note(2, 'end: 2026-12-06\n');
    await setup(page, 'Calendar', { [path('Beta')]: beta });
    const entry = page.locator('.db-cal-entry[data-calendar-entry="Identity fixture/Beta.md"]').first();
    await entry.hover();
    await entry.getByRole('button', { name: 'Edit start date for Beta' }).click();
    await expect(picker(page)).toBeVisible();
    const input = picker(page).getByRole('textbox', { name: 'Date', exact: true });
    await input.fill('2026-12-0');
    await stamp(input);
    await rewrite(page, 'Beta', 'other: 0', 'other: 5');
    await expect(entry.locator('.db-cal-entry-field')).toHaveText('5');
    await expectSameFocusedInput(input, '2026-12-0', [9, 9]);
    await input.press('3');
    await input.press('Enter');
    await expect.poll(() => read(page, path('Beta'))).toBe(beta.replace('other: 0', 'other: 5').replace('due: 2026-12-04', 'due: 2026-12-03'));
  });
});
