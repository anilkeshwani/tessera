import type { Locator, Page } from '@playwright/test';
import { boot, openFile, read, seed } from './databases_helpers';
import { expect, test } from './harness';

const path = (name: string) => `Group fixture/${name}.md`;
const original = (name: string, status?: string) =>
  `---\n${status ? `status: ${status} # Keep the status comment\n` : ''}detail:  Invented detail\n---\n# ${name}\n`;
const base = `filters: file.inFolder("Group fixture") && file.ext == "md"
formulas:
  stage: status
views:
  - type: table
    name: Table
    groupBy: {property: note.status}
    sort: [{property: file.name, direction: ASC}]
    order: [file.name, status, detail]
  - type: list
    name: List
    groupBy: {property: note.status}
    order: [file.name, status]
  - type: cards
    name: Gallery
    groupBy: {property: note.status}
    order: [file.name, status]
  - type: table
    name: Formula
    groupBy: {property: formula.stage}
    order: [file.name, formula.stage]
`;

async function setup(page: Page, layout = 'Table') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seed(page, {
    [path('Alpha')]: original('Alpha', 'Active'),
    [path('Beta')]: original('Beta', 'Active'),
    [path('Gamma')]: original('Gamma', 'Done'),
    [path('Delta')]: original('Delta'),
    'Group fixture.base': base,
  });
  await openFile(page, 'Group fixture.base');
  if (layout !== 'Table') await page.getByRole('tab', { name: layout, exact: true }).click();
  await expect(grip(page, 'Alpha')).toBeVisible();
}

const grip = (page: Page, name: string) => page.getByRole('button', { name: `Move ${name}`, exact: true });
const row = (page: Page, name: string) => page.locator(`.db-tr[data-path="${path(name)}"]`);
const head = (page: Page, label: string) =>
  page.locator('.db-group-toggle, .db-section-head').filter({ hasText: label });
const ghost = (page: Page) => page.locator('.db-group-ghost');

async function center(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function lift(page: Page, from: Locator, to: Locator) {
  const start = await center(from);
  const end = await center(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await expect(ghost(page)).toBeVisible();
}

test('moves a table row onto another group and undoes it', async ({ app: page }) => {
  await setup(page);
  await lift(page, grip(page, 'Alpha'), row(page, 'Gamma').locator('[data-col="detail"]'));
  await expect(page.locator('.db-group-tr.is-group-drop')).toContainText('Done');
  await expect(ghost(page)).toContainText('Move to Done');
  await page.mouse.up();
  await expect(row(page, 'Alpha')).toHaveAttribute('data-db-group', 'Done');
  await expect.poll(() => read(page, path('Alpha'))).toContain('status: Done # Keep the status comment');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(row(page, 'Alpha')).toHaveAttribute('data-db-group', 'Active');
  expect(await read(page, path('Alpha'))).toBe(original('Alpha', 'Active'));
});

for (const layout of ['List', 'Gallery']) {
  test(`moves a ${layout.toLowerCase()} item by dropping on another item`, async ({ app: page }) => {
    await setup(page, layout);
    const target = layout === 'List' ? page.locator(`.db-list-row[data-path="${path('Gamma')}"]`)
      : page.locator('.db-gallery .db-card[aria-label="Gamma"]');
    await lift(page, grip(page, 'Alpha'), target);
    await expect(ghost(page)).toContainText('Move to Done');
    await expect(page.locator('[data-db-group="Done"].is-group-drop').first()).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => read(page, path('Alpha'))).toContain('status: Done');
    await expect(page.locator('[data-db-group="Done"]').filter({ has: grip(page, 'Alpha') })).toHaveCount(1);
    await grip(page, 'Alpha').press('Enter');
    await expect(page.getByRole('menu')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Active', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => read(page, path('Alpha'))).toContain('status: Active');
  });
}

test('moves the selected table rows onto a collapsed group in one undo step', async ({ app: page }) => {
  await setup(page);
  for (const name of ['Alpha', 'Beta']) {
    await row(page, name).hover();
    await row(page, name).getByRole('checkbox', { name: 'Select row' }).click();
  }
  await head(page, 'Done').click();
  await expect(head(page, 'Done')).toHaveAttribute('aria-expanded', 'false');
  await lift(page, grip(page, 'Alpha'), head(page, 'Done'));
  await expect(ghost(page)).toContainText('Move to Done');
  await expect(ghost(page)).toContainText('2 pages');
  await page.mouse.up();
  await expect(head(page, 'Done')).toContainText('3');
  await expect(row(page, 'Alpha')).toHaveCount(0);
  await expect(row(page, 'Beta')).toHaveCount(0);
  for (const name of ['Alpha', 'Beta']) expect(await read(page, path(name))).toContain('status: Done');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(head(page, 'Done')).toContainText('1');
  for (const name of ['Alpha', 'Beta']) expect(await read(page, path(name))).toBe(original(name, 'Active'));
});

test('refuses a formula destination with a notice', async ({ app: page }) => {
  await setup(page, 'Formula');
  await lift(page, grip(page, 'Alpha'), head(page, 'Done'));
  await expect(ghost(page)).toContainText('A formula group cannot be changed');
  await page.mouse.up();
  await expect(page.locator('.notice').filter({ hasText: 'A formula group cannot be changed' })).toBeVisible();
  expect(await read(page, path('Alpha'))).toBe(original('Alpha', 'Active'));
});

test('treats small movement as a click and leaves notes untouched on cancellation or a same-group drop', async ({ app: page }) => {
  await setup(page);
  await page.evaluate(() => {
    document.body.dataset.groupFixtureWrites = '0';
    window.__tessera!.vault.on('modify', (entry) => {
      if (entry.path.startsWith('Group fixture/')) {
        document.body.dataset.groupFixtureWrites = String(Number(document.body.dataset.groupFixtureWrites) + 1);
      }
    });
  });
  const start = await center(grip(page, 'Alpha'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 2, start.y);
  await page.mouse.up();
  await expect(ghost(page)).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Done', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await lift(page, grip(page, 'Alpha'), head(page, 'Active'));
  await expect(page.locator('.is-group-drop')).toHaveCount(0);
  await page.mouse.up();
  await lift(page, grip(page, 'Alpha'), head(page, 'Done'));
  await page.keyboard.press('Escape');
  await page.mouse.move(start.x, start.y);
  await page.mouse.up();
  await expect(ghost(page)).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await row(page, 'Alpha').getByText('Alpha', { exact: true }).click();
  // The peek hides its own title once the note's matching "# Alpha" heading renders, so check the path.
  await expect(page.locator('.db-peek')).toHaveAttribute('data-path', path('Alpha'));
  await expect(page.locator('body')).toHaveAttribute('data-group-fixture-writes', '0');
  expect(await read(page, path('Alpha'))).toBe(original('Alpha', 'Active'));
});

test('clears the group property using the focused row menu', async ({ app: page }) => {
  await setup(page);
  await row(page, 'Alpha').locator('[data-col="detail"]').click();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Move to group' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Done', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'None (clear property)', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'Alpha')).toHaveAttribute('data-db-group', 'None');
  expect(await read(page, path('Alpha'))).not.toContain('status:');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(row(page, 'Alpha')).toHaveAttribute('data-db-group', 'Active');
});

test('scrolls and drops in a grouped table of 10,000 notes @perf', async ({ app: page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    for (let i = 0; i < 10_000; i += 250) await Promise.all(Array.from({ length: 250 }, (_, j) => {
      const n = i + j;
      const status = n < 38 ? 'Alpha' : n < 5000 ? 'Bravo' : 'Charlie';
      return app.vault.create(`Flights/Flight ${String(n).padStart(5, '0')}.md`,
        `---\nstatus: ${status}\neffort: ${n % 9}\n---\nInvented flight note.\n`);
    }));
    await app.vault.create('Flights.base',
      'filters: file.inFolder("Flights")\nviews:\n  - type: table\n    name: Flights\n    groupBy: {property: note.status}\n    sort: [{property: file.name, direction: ASC}]\n    order: [file.name, status, effort]\n');
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
  });
  await openFile(page, 'Flights.base');
  const grid = page.getByRole('grid', { name: 'Database table' });
  await expect(grid).toHaveAttribute('aria-rowcount', '10005');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
  const measure = async (scroll: boolean) => {
    const before = await metrics();
    const frames = await grid.evaluate(async (el, scroll) => {
      const intervals: number[] = [];
      let last = await new Promise<number>(requestAnimationFrame);
      let mounted = 0;
      for (let i = 0; i < 90; i++) {
        if (scroll) el.scrollTop += 14;
        const at = await new Promise<number>(requestAnimationFrame);
        intervals.push(at - last);
        last = at;
        if (i % 10 === 0) mounted = Math.max(mounted, el.querySelectorAll('.db-tbody .db-tr').length);
      }
      intervals.sort((a, b) => a - b);
      return { frameP95: intervals[85], mounted, scrollTop: el.scrollTop };
    }, scroll);
    const after = await metrics();
    return { ...frames, layouts: after.LayoutCount - before.LayoutCount,
      layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000, taskMs: (after.TaskDuration - before.TaskDuration) * 1000 };
  };
  const scroll = await measure(true);
  expect(scroll.mounted).toBeLessThan(50);
  if (process.env.TESSERA_GROUP_DRAG_BASELINE === '1') {
    console.log(`grouped table 10k baseline: ${JSON.stringify({ scroll })}`);
    return;
  }

  const handle = grip(page, 'Flight 00000');
  await grid.evaluate((el) => { el.scrollTop = 0; });
  const from = await center(handle);
  const box = (await grid.boundingBox())!;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 160, box.y + box.height - 8, { steps: 8 });
  const drag = await measure(false);
  console.log(`grouped table 10k with drag: ${JSON.stringify({ scroll, drag })}`);
  expect(drag.mounted).toBeLessThan(50);
  expect(drag.scrollTop).toBeGreaterThan(800);
  await page.mouse.move(from.x + 160, box.y + 8);
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeLessThan(drag.scrollTop - 100);
  await page.mouse.move(from.x + 160, box.y + box.height - 40);
  await expect(ghost(page)).toContainText('Move to Bravo');
  await page.mouse.up();
  await expect.poll(() => read(page, 'Flights/Flight 00000.md')).toContain('status: Bravo');
});

test('a drag survives another note changing and the table grip stays out of the Tab order', async ({ app: page }) => {
  await setup(page);
  await expect(grip(page, 'Alpha')).toHaveAttribute('tabindex', '-1');
  await lift(page, grip(page, 'Alpha'), row(page, 'Gamma').locator('[data-col="detail"]'));
  // Saving any note rebuilds the view's groups mid-drag.
  await page.evaluate((p) => window.__tessera!.vault.modify(p, '---\nstatus: Active\ndetail: Edited during the drag\n---\n# Beta\n'), path('Beta'));
  await expect(row(page, 'Beta').locator('[data-col="detail"]')).toContainText('Edited during the drag');
  await expect(ghost(page)).toBeVisible();
  const end = await center(row(page, 'Gamma').locator('[data-col="detail"]'));
  await page.mouse.move(end.x + 3, end.y, { steps: 2 });
  await page.mouse.up();
  await expect.poll(() => read(page, path('Alpha'))).toContain('status: Done # Keep the status comment');
});
