import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed, seedProjects } from './databases_helpers';

// Inline editing in the table: one test per column type, each checking that the edit rewrites only
// its own frontmatter line, plus keyboard navigation, paste and the .base file round trip.

const QUOTED = `---
# Hand-written frontmatter: comments, quoting and key order must survive a cell edit.
status: "In progress" # set by hand
impact: 'High'
due: 2026-06-01
done: false
effort: 3
tags:
  - garden # first tag
owner: "[[Ada]]"
url: https://example.org/quoted
extra: keep me
---
# Quoted

Body text stays.
`;

const ROW = (name: string) => `.db-tbody .db-tr[data-path="Tracker/${name}.md"]`;
const cell = (page: Page, name: string, col: string) => page.locator(`${ROW(name)} .db-td[data-col="${col}"]`);

/** Lines of `before` that are missing from `after`: an edit of one property should drop at most one line. */
function changedLines(before: string, after: string): string[] {
  const rest = after.split('\n');
  return before.split('\n').filter((l) => {
    const i = rest.indexOf(l);
    if (i < 0) return true;
    rest.splice(i, 1);
    return false;
  });
}

async function setup(page: Page) {
  test.skip(test.info().project.name === 'mobile', 'desktop table');
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seedProjects(page);
  await seed(page, { 'Tracker/Quoted.md': QUOTED });
  await openFile(page, 'Tracker/Tracker.base');
  await expect(page.locator('.db-tbody .db-tr')).toHaveCount(8, { timeout: 20_000 });
}

async function expectOneLineChanged(page: Page, line: RegExp) {
  await expect.poll(async () => changedLines(QUOTED, await read(page, 'Tracker/Quoted.md')).length).toBeGreaterThan(0);
  const after = await read(page, 'Tracker/Quoted.md');
  const gone = changedLines(QUOTED, after);
  expect(gone.length, `changed lines: ${gone.join(' | ')}`).toBe(1);
  expect(after).toMatch(line);
  expect(after).toContain('# Hand-written frontmatter');
  expect(after).toContain('extra: keep me');
  expect(after).toContain('Body text stays.');
}

test.describe('database inline editing', () => {
  test.beforeEach(async ({ app: page }) => setup(page));

  test('text and URL cells edit in place', async ({ app: page }) => {
    await cell(page, 'Quoted', 'url').dblclick();
    await page.locator('.bs-editor').fill('https://example.org/changed');
    await page.locator('.bs-editor').press('Enter');
    await expectOneLineChanged(page, /^url: https:\/\/example\.org\/changed$/m);
    await expect(cell(page, 'Quoted', 'url')).toContainText('example.org/changed');
  });

  test('number cells parse the typed value', async ({ app: page }) => {
    await cell(page, 'Quoted', 'effort').click();
    await page.keyboard.type('1,250');
    await page.keyboard.press('Enter');
    await expectOneLineChanged(page, /^effort: 1250$/m);
  });

  test('checkbox cells toggle with a click', async ({ app: page }) => {
    await cell(page, 'Quoted', 'done').locator('.db-check').click();
    await expectOneLineChanged(page, /^done: true$/m);
    await expect(cell(page, 'Quoted', 'done').locator('.db-check')).toHaveAttribute('aria-checked', 'true');
  });

  test('date cells use the date picker', async ({ app: page }) => {
    await cell(page, 'Quoted', 'due').click();
    await page.keyboard.press('Enter');
    const input = page.locator('.db-datepicker input[aria-label="Date"]');
    await expect(input).toHaveValue('2026-06-01');
    await input.fill('2026-07-04');
    await input.press('Enter');
    await expectOneLineChanged(page, /^due: 2026-07-04$/m);
    await expect(cell(page, 'Quoted', 'due')).toContainText('Jul 4, 2026');
  });

  test('select cells pick or create an option', async ({ app: page }) => {
    await cell(page, 'Quoted', 'status').dblclick();
    const picker = page.locator('.db-option-picker');
    await expect(picker.locator('.db-option', { hasText: 'Planned' })).toBeVisible();
    await picker.locator('.db-option-input').fill('Review');
    await expect(picker.locator('.db-option.is-create')).toContainText('Review');
    await picker.locator('.db-option-input').press('Enter');
    await expectOneLineChanged(page, /^status: "?Review"?/m);
    await expect(cell(page, 'Quoted', 'status').locator('.db-chip')).toHaveText('Review');
  });

  test('tag cells add values to the list', async ({ app: page }) => {
    await cell(page, 'Quoted', 'tags').dblclick();
    const picker = page.locator('.db-option-picker');
    await picker.locator('.db-option-input').fill('urgent');
    await picker.locator('.db-option-input').press('Enter');
    await picker.locator('.db-option-input').press('Tab');
    await expect.poll(() => read(page, 'Tracker/Quoted.md')).toMatch(/tags:\n {2}- garden.*\n {2}- urgent\n/);
    const after = await read(page, 'Tracker/Quoted.md');
    expect(after).toContain('status: "In progress" # set by hand');
    expect(after).toContain("impact: 'High'");
    expect(after).toContain('Body text stays.');
  });

  test('the title cell renames the file', async ({ app: page }) => {
    await cell(page, 'Quoted', 'file.name').click();
    await page.keyboard.press('Enter');
    await page.locator('.bs-editor.is-title').fill('Quoted renamed');
    await page.locator('.bs-editor.is-title').press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.exists('Tracker/Quoted renamed.md'))).toBe(true);
    expect(await read(page, 'Tracker/Quoted renamed.md')).toBe(QUOTED);
  });

  test('a cell edit keeps the spacing before comments elsewhere in the frontmatter', async ({ app: page }) => {
    // Known defect in the shared frontmatter writer (src/core/frontmatter.ts): the yaml library
    // re-serializes the block and collapses "garden   # note" to "garden # note". Remove test.fail when fixed.
    test.fail();
    const spaced = QUOTED.replace('  - garden # first tag', '  - garden   # first tag');
    await seed(page, { 'Tracker/Quoted.md': spaced });
    await cell(page, 'Quoted', 'effort').click();
    await page.keyboard.type('5');
    await page.keyboard.press('Enter');
    await expect.poll(() => read(page, 'Tracker/Quoted.md')).toContain('effort: 5');
    expect(await read(page, 'Tracker/Quoted.md')).toContain('  - garden   # first tag');
  });

  test('Escape cancels an edit without writing', async ({ app: page }) => {
    await cell(page, 'Quoted', 'url').dblclick();
    await page.locator('.bs-editor').fill('https://example.org/discarded');
    await page.locator('.bs-editor').press('Escape');
    await expect(page.locator('.bs-editor')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await read(page, 'Tracker/Quoted.md')).toBe(QUOTED);
  });

  test('arrow keys, Tab and typing move and edit the focused cell', async ({ app: page }) => {
    const focused = page.locator('.db-td[aria-selected="true"]');
    await cell(page, 'Bike repair day', 'status').click();
    await expect(focused).toHaveAttribute('data-col', 'status');
    await page.keyboard.press('ArrowRight');
    await expect(focused).toHaveAttribute('data-col', 'impact');
    await page.keyboard.press('ArrowDown');
    await expect(focused.locator('xpath=..')).toHaveAttribute('data-path', 'Tracker/Library kiosk.md');
    await page.keyboard.press('Tab');
    await expect(focused).toHaveAttribute('data-col', 'due');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowLeft');
    await expect(focused).toHaveAttribute('data-col', 'status');

    // Typing on an effort cell starts the editor with that character; Enter commits and moves down.
    await cell(page, 'Library kiosk', 'effort').click();
    await page.keyboard.type('42');
    await page.keyboard.press('Enter');
    await expect.poll(() => read(page, 'Tracker/Library kiosk.md')).toContain('effort: 42');
    await expect(focused.locator('xpath=..')).toHaveAttribute('data-path', 'Tracker/Mural.md');
    await expect(focused).toHaveAttribute('data-col', 'effort');

    // Delete clears the focused property.
    await page.keyboard.press('Delete');
    await expect.poll(() => read(page, 'Tracker/Mural.md')).not.toContain('effort:');
  });

  test('pasting tab-separated text fills a range of cells', async ({ app: page }) => {
    await cell(page, 'Bike repair day', 'effort').click();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '11\n12\n13');
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await expect.poll(() => read(page, 'Tracker/Bike repair day.md')).toContain('effort: 11');
    await expect.poll(() => read(page, 'Tracker/Library kiosk.md')).toContain('effort: 12');
    await expect.poll(() => read(page, 'Tracker/Mural.md')).toContain('effort: 13');
  });
});

test.describe('database file round trip', () => {
  const ODD = `# A comment at the top stays.
filters:
  and:
    - file.inFolder("Tracker")
    - file.ext == "md"
x-sync:
  owner: someone
  revision: 7
views:
  - type: table
    name: All projects
    # comment inside a view
    order:
      - file.name
      - status
      - effort
    pluginOptions:
      density: compact
      flags:
        - a
        - b
    tessera:
      futureKey: 1
`;

  test('unknown keys, comments and future tessera keys survive UI edits', async ({ app: page }) => {
    test.skip(test.info().project.name === 'mobile', 'desktop table');
    await page.setViewportSize({ width: 1440, height: 900 });
    await boot(page);
    await seedProjects(page);
    await seed(page, { 'Tracker/Odd.base': ODD });
    await openFile(page, 'Tracker/Odd.base');
    await expect(page.locator('.db-tbody .db-tr')).toHaveCount(7, { timeout: 20_000 });

    // Sort, hide and wrap through the header menu: three writes to the view.
    await page.locator('.db-th[data-col="effort"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Sort descending' }).click();
    await page.locator('.db-th[data-col="status"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Wrap text' }).click();
    await page.keyboard.press('Escape');
    await expect.poll(() => read(page, 'Tracker/Odd.base')).toContain('wrap:');

    const text = await read(page, 'Tracker/Odd.base');
    for (const kept of ['# A comment at the top stays.', 'x-sync:', 'owner: someone', 'revision: 7', '# comment inside a view', 'pluginOptions:', 'density: compact', '- a', '- b', 'futureKey: 1']) {
      expect(text, `kept: ${kept}`).toContain(kept);
    }
    expect(text).toMatch(/sort:\n\s+- property: effort\n\s+direction: DESC/);
    expect(text).toMatch(/wrap:\n\s+- status/);
  });

  test('column resize, reorder and hide persist after reopening', async ({ app: page }) => {
    test.skip(test.info().project.name === 'mobile', 'desktop table');
    await page.setViewportSize({ width: 1440, height: 900 });
    await boot(page);
    await seedProjects(page);
    await openFile(page, 'Tracker/Tracker.base');
    await expect(page.locator('.db-tbody .db-tr')).toHaveCount(7, { timeout: 20_000 });

    // Resize "status" by 80px.
    const handle = page.locator('.db-th[data-col="status"] .db-resize');
    const before = (await page.locator('.db-th[data-col="status"]').boundingBox())!.width;
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 5, { steps: 4 });
    await page.mouse.move(box.x + 84, box.y + 5, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/columnSize:\n\s+status: \d+/);
    const saved = Number(/columnSize:\n\s+status: (\d+)/.exec(await read(page, 'Tracker/Tracker.base'))![1]);
    expect(saved).toBeGreaterThan(before + 60);

    // Drag "due" before "status".
    await page.locator('.db-th[data-col="due"]').dragTo(page.locator('.db-th[data-col="status"]'), { targetPosition: { x: 10, y: 10 } });
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/order:\n\s+- file\.name\n\s+- due\n\s+- status/);

    // Hide "owner" from the header menu.
    await page.locator('.db-th[data-col="owner"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Hide in view' }).click();
    const firstView = async () => (await read(page, 'Tracker/Tracker.base')).split('  - type: kanban')[0];
    await expect.poll(async () => (await firstView()).includes('- owner')).toBe(false);

    // Reload the app: the view comes back from the saved file.
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 30_000 });
    await page.waitForFunction(() => !!window.__tessera);
    await openFile(page, 'Tracker/Tracker.base');
    await expect(page.locator('.db-tbody .db-tr')).toHaveCount(7, { timeout: 20_000 });
    const ids = await page.locator('.db-thead .db-th').evaluateAll((els) => els.map((e) => e.getAttribute('data-col')));
    expect(ids.slice(0, 3)).toEqual(['file.name', 'due', 'status']);
    expect(ids).not.toContain('owner');
    const width = (await page.locator('.db-th[data-col="status"]').boundingBox())!.width;
    expect(Math.abs(width - saved)).toBeLessThanOrEqual(1);
  });
});
