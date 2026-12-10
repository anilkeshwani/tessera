import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed, setTheme } from './databases_helpers';

test.use({ timezoneId: 'America/New_York' });

const path = 'Festival/Festival.base';
const calendar = (page: Page) => page.locator('.db-cal');
const mode = (page: Page, name: string) => calendar(page).getByRole('button', { name, exact: true });
const entry = (page: Page, name: string) => calendar(page).getByRole('button', { name, exact: true });
const cell = (page: Page, date: string) => calendar(page).locator(`[data-calendar-date="${date}"]`);
const dateButton = (page: Page, date: string) => cell(page, date).getByRole('button').first();

async function festival(page: Page) {
  await page.clock.setFixedTime(new Date('2026-05-14T14:30:00Z'));
  await boot(page);
  const notes: Record<string, string> = {};
  for (const [title, properties] of [
    ['Garden exhibit', 'start: 2026-05-13\nend: 2026-05-18\nstatus: Confirmed\nseats: 20'],
    ['Letterpress lesson', 'start: 2026-05-14T09:00\nend: 2026-05-14T10:30\nstatus: Workshop\nseats: 12'],
    ['Book repair', 'start: 2026-05-14T09:15\nend: 2026-05-14T11:00\nstatus: Workshop\nseats: 10'],
    ['Morning market', 'start: 2026-05-14\nstatus: Confirmed\nseats: 15'],
    ['Open studio', 'start: 2026-05-14\nstatus: Confirmed\nseats: 9'],
    ['Poster exchange', 'start: 2026-05-14\nstatus: Tentative\nseats: 10'],
    ['Lantern workshop', 'start: 2026-05-15T14:00\nend: 2026-05-15T15:30\nstatus: Workshop\nseats: 10'],
    ['Poetry reading', 'start: 2026-05-20\nstatus: Confirmed\nseats: 10'],
    ['Closing picnic', 'start: 2026-05-29\nend: 2026-06-01\nstatus: Tentative\nseats: 25'],
    ['Volunteer desk', 'status: Tentative\nseats: 5'],
    ['Zine launch', 'start: 2026-05-18\nstatus: Workshop\nseats: 4'],
    ['Street banners', 'start: 2026-05-04\nend: 2026-05-08\nstatus: Tentative\nseats: 2'],
    ['Planning walk', 'start: 2026-05-09\nstatus: Confirmed\nseats: 4'],
  ]) notes[`Festival/${title}.md`] = `---\n${properties}\n---\n# ${title}\n\nThe neighborhood spring festival.\n`;
  await seed(page, {
    ...notes,
    'Templates/Festival entry.md': '---\nstart: 2020-01-01\nstatus: Tentative\n---\n# Festival entry template\n',
    [path]: `# Neighborhood festival
filters: { and: ['file.inFolder("Festival")', 'file.ext == "md"'] }
views:
  - type: calendar
    name: Schedule
    order: [file.name, status, seats]
    summaries: { seats: Sum }
    extensionField: preserve
    tessera:
      template: Templates/Festival entry.md
      calendar:
        date: note.start
        end: note.end
        color: note.status
        day: 2026-05-14
        weekdaysUnknown: preserve
  - type: other-plugin
    name: Archive
    external: { keep: true }
`,
    'Layout picker.base': 'views: [{ type: table, name: Table }]\n',
  });
  await openFile(page, path);
  await expect(calendar(page).locator('.db-cal-month')).toBeVisible();
  await expect(calendar(page).getByText('12 entries')).toBeVisible();
}

async function drag(page: Page, from: Locator, to: Locator, destination?: { x: number; y: number }) {
  const source = (await from.boundingBox())!;
  const target = (await to.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + (destination?.x ?? target.width / 2), target.y + (destination?.y ?? target.height / 2), { steps: 9 });
  await page.mouse.up();
}

test('schedules entries in every layout and preserves calendar view options', async ({ app: page }) => {
  test.setTimeout(90_000);
  // This walkthrough drives the desktop layout: pointer drags on the timeline, hover previews and context menus.
  await page.setViewportSize({ width: 1440, height: 900 });
  await festival(page);
  await expect(dateButton(page, '2026-05-14')).toHaveAttribute('aria-current', 'date');
  await expect(calendar(page).getByLabel('Calculations for this period')).toContainText('131');
  await expect(entry(page, 'Garden exhibit')).toHaveCount(2);

  await page.getByRole('button', { name: /more on Thursday, May 14/ }).click();
  const more = page.getByRole('dialog', { name: 'Thursday, May 14, 2026' });
  await expect(more.getByRole('button', { name: 'Poster exchange' })).toBeVisible();
  await page.keyboard.press('Escape');

  await dateButton(page, '2026-05-14').focus();
  await page.keyboard.press('ArrowRight');
  await expect(dateButton(page, '2026-05-15')).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect(calendar(page).getByRole('button', { name: 'Choose month and year, June 2026' })).toBeVisible();
  await page.keyboard.press('T');
  await expect(dateButton(page, '2026-05-14')).toBeFocused();
  await page.keyboard.press('W');
  await expect(calendar(page).locator('.db-cal-hours')).toBeVisible();
  await expect(calendar(page).locator('.db-cal-all-day').getByRole('button', { name: 'Garden exhibit', exact: true })).toBeVisible();
  const timed = calendar(page).locator('.db-cal-entry.is-timed');
  await expect(timed.filter({ has: page.getByRole('button', { name: 'Letterpress lesson', exact: true }) })).toBeVisible();
  await expect(timed.filter({ has: page.getByRole('button', { name: 'Book repair', exact: true }) })).toBeVisible();
  await expect(calendar(page).getByLabel('Current time')).toBeVisible();
  await page.keyboard.press('D');
  await expect(calendar(page).locator('.db-cal-time-day')).toHaveCount(1);
  const lesson = timed.filter({ has: page.getByRole('button', { name: 'Letterpress lesson', exact: true }) });
  const timeline = calendar(page).locator('.db-cal-time-day');
  let timelineBox = (await timeline.boundingBox())!;
  await drag(page, lesson.getByRole('button', { name: 'Edit end date for Letterpress lesson' }), timeline,
    { x: timelineBox.width / 4, y: timelineBox.height * 10.75 / 24 });
  await expect.poll(() => read(page, 'Festival/Letterpress lesson.md')).toContain('end: 2026-05-14T10:45');
  await expect(entry(page, 'Letterpress lesson')).toHaveAttribute('title', /10:45/);
  timelineBox = (await timeline.boundingBox())!;
  const lessonBox = (await entry(page, 'Letterpress lesson').boundingBox())!;
  await drag(page, entry(page, 'Letterpress lesson'), timeline, {
    x: lessonBox.x + lessonBox.width / 2 - timelineBox.x,
    y: lessonBox.y + lessonBox.height / 2 - timelineBox.y + timelineBox.height / 24 / 2,
  });
  await expect.poll(() => read(page, 'Festival/Letterpress lesson.md')).toContain('start: 2026-05-14T09:30');
  await dateButton(page, '2026-05-14').focus();
  await page.keyboard.press('A');
  await expect(calendar(page).getByLabel('Agenda', { exact: true })).toBeVisible();
  await dateButton(page, '2026-05-14').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: /Side peek/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await mode(page, 'Month').click();

  const poetry = entry(page, 'Poetry reading');
  await expect(poetry).toBeVisible();
  await drag(page, poetry, cell(page, '2026-05-21'), { x: 36, y: 18 });
  await expect.poll(() => read(page, 'Festival/Poetry reading.md')).toContain('start: 2026-05-21');
  await dateButton(page, '2026-05-21').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(() => read(page, 'Festival/Poetry reading.md')).toContain('start: 2026-05-20');
  // The grid redraws after the undo lands on disk; hovering the old entry would lose the preview.
  const may20 = (await cell(page, '2026-05-20').getAttribute('data-calendar-drop'))!;
  await expect(calendar(page).locator('.db-cal-entry', { has: page.getByRole('button', { name: 'Poetry reading', exact: true }) })).toHaveAttribute('data-calendar-entry-day', may20);
  await poetry.hover();
  await expect(page.locator('.md-hover-card')).toContainText('Poetry reading');
  await poetry.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Open in side peek' })).toBeVisible();
  await page.keyboard.press('Escape');
  await poetry.click();
  await expect(page.getByRole('region', { name: 'Side peek: Poetry reading' })).toBeVisible();
  await page.keyboard.press('Escape');
  await poetry.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Festival/Poetry reading.md');
  await page.evaluate((p) => {
    const workspace = window.__tessera!.workspace;
    workspace.setActiveLeaf(workspace.leavesForFile(p)[0]);
  }, path);

  const end = calendar(page).getByRole('button', { name: 'Edit end date for Garden exhibit', exact: true });
  await drag(page, end, cell(page, '2026-05-19'), { x: 35, y: 15 });
  await expect.poll(() => read(page, 'Festival/Garden exhibit.md')).toContain('end: 2026-05-19');

  await calendar(page).getByRole('button', { name: 'No date 1' }).click();
  await drag(page, entry(page, 'Volunteer desk'), cell(page, '2026-05-20'), { x: 35, y: 16 });
  await expect.poll(() => read(page, 'Festival/Volunteer desk.md')).toContain('start: 2026-05-20');
  await expect(calendar(page).getByRole('button', { name: /No date/ })).toHaveCount(0);

  await dateButton(page, '2026-05-19').dblclick();
  await expect(page.getByRole('region', { name: 'Side peek: Untitled' })).toContainText('Festival entry template');
  expect(await read(page, 'Festival/Untitled.md')).toContain('start: 2026-05-19');
  await page.keyboard.press('Escape');
  await dateButton(page, '2026-05-18').focus();
  await page.keyboard.press('N');
  await expect.poll(() => read(page, 'Festival/Untitled 1.md').catch(() => '')).toContain('start: 2026-05-18');
  await page.keyboard.press('Escape');

  await calendar(page).getByRole('button', { name: 'Quick filter', exact: true }).click();
  await page.getByRole('textbox', { name: 'Entry title' }).fill('Poetry');
  await expect(calendar(page).getByText('1 entry', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await calendar(page).getByRole('button', { name: 'Clear quick filters' }).click();

  await calendar(page).getByRole('button', { name: 'Calendar options', exact: true }).click();
  const options = page.getByRole('dialog', { name: 'Calendar options' });
  await options.getByLabel('Week starts on').selectOption('sunday');
  await options.getByLabel('Show weekends').uncheck();
  await options.getByLabel('Show week numbers').check();
  await options.getByLabel('seats', { exact: true }).check();
  await page.keyboard.press('Escape');
  await calendar(page).getByRole('button', { name: 'Choose month and year, May 2026' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose month and year' });
  await picker.getByRole('spinbutton', { name: 'Year' }).fill('2027');
  await picker.getByRole('button', { name: 'January' }).click();
  await mode(page, 'Agenda').click();
  await expect.poll(() => read(page, path)).toContain('mode: agenda');
  const persisted = await read(page, path);
  for (const text of ['# Neighborhood festival', 'type: calendar', 'type: other-plugin', 'keep: true', 'extensionField: preserve', 'weekdaysUnknown: preserve', 'weekStart: sunday', 'weekends: false', 'weekNumbers: true', 'file.name']) {
    expect(persisted).toContain(text);
  }
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await openFile(page, path);
  await expect(mode(page, 'Agenda')).toHaveAttribute('aria-pressed', 'true');
  await expect(calendar(page).getByRole('button', { name: 'Choose month and year, January 2027' })).toBeVisible();
  await calendar(page).getByRole('button', { name: 'Calendar options', exact: true }).click();
  await expect(options.getByLabel('Week starts on')).toHaveValue('sunday');
  await expect(options.getByLabel('Show weekends')).not.toBeChecked();
  await expect(options.getByLabel('Show week numbers')).toBeChecked();
  await expect(options.getByLabel('seats', { exact: true })).toBeChecked();
  await options.getByLabel('Show weekends').check();
  await options.getByLabel('Date property', { exact: true }).selectOption('file.ctime');
  await page.keyboard.press('Escape');
  const created = await page.evaluate(() => {
    const date = new Date(window.__tessera!.vault.get('Festival/Book repair.md')!.stat.ctime);
    return { year: String(date.getFullYear()), month: date.toLocaleString('en', { month: 'long' }) };
  });
  await calendar(page).getByRole('button', { name: /Choose month and year/ }).click();
  await picker.getByRole('spinbutton', { name: 'Year' }).fill(created.year);
  await picker.getByRole('button', { name: created.month }).click();
  await mode(page, 'Month').click();
  const readonly = calendar(page).locator('.db-cal-entry.is-readonly').first().getByRole('button').first();
  await expect(readonly).toBeVisible();
  await expect(readonly).toHaveCSS('cursor', 'not-allowed');
  await drag(page, readonly, calendar(page).locator('.db-cal-cell').nth(4));
  await expect(page.getByText('“Created” is read-only.')).toBeVisible();

  await openFile(page, 'Layout picker.base');
  await page.getByRole('button', { name: 'More database actions' }).click();
  await page.getByText('New calendar view', { exact: true }).click();
  await expect(calendar(page).locator('.db-cal-month')).toBeVisible();
  await expect.poll(() => read(page, 'Layout picker.base')).toContain('type: calendar');
});

test('refuses crossed month grips and restores both endpoints in one undo', async ({ app: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-05-06T12:00:00Z'));
  await boot(page);
  const session = 'Tour.md';
  const before = '---\nstart: "2026-05-05T14:00:00.123"\nend: "2026-05-07T10:00:00.45"\n---\n# Tour\n';
  await seed(page, {
    [session]: before,
    'Tours.base': `filters: 'file.name == "Tour.md"'
views:
  - type: calendar
    name: Tours
    order: [file.name]
    tessera:
      calendar: { date: note.start, end: note.end, day: 2026-05-06 }
`,
  });
  await openFile(page, 'Tours.base');
  const month = calendar(page).locator('.db-cal-month');
  const start = month.getByRole('button', { name: 'Edit start date for Tour' });
  const finish = month.getByRole('button', { name: 'Edit end date for Tour' });
  await expect(start).toBeVisible();
  await drag(page, finish, cell(page, '2026-05-05'), { x: 34, y: 20 });
  await expect(page.getByText('The end date must follow the start date.').first()).toBeVisible();
  expect(await read(page, session)).toBe(before);
  await drag(page, start, cell(page, '2026-05-07'), { x: 34, y: 20 });
  expect(await read(page, session)).toBe(before);
  await drag(page, month.getByRole('button', { name: 'Tour', exact: true }), cell(page, '2026-05-12'), { x: 36, y: 18 });
  await expect.poll(() => read(page, session)).toContain('2026-05-12T14:00:00.123');
  expect(await read(page, session)).toContain('2026-05-14T10:00:00.45');
  await dateButton(page, '2026-05-12').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(() => read(page, session)).toBe(before);
});

test('refuses to reschedule spans with formula and file-time ends or a list of dates', async ({ app: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-05-06T12:00:00Z'));
  await boot(page);
  const before = '---\nstart: 2026-05-05\n---\n# Tour\n';
  const list = '---\nstart: [2026-05-05, 2026-05-08]\n---\n# Choice\n';
  await seed(page, {
    'Tours/Tour.md': before,
    'Tours/Choice.md': list,
    'Read-only.base': `filters: { and: ['file.inFolder("Tours")', 'file.ext == "md"'] }
formulas:
  finish: 'date("2026-05-07")'
views:
  - type: calendar
    name: Formula finish
    order: [file.name]
    tessera:
      calendar: { date: note.start, end: formula.finish, day: 2026-05-06 }
  - type: calendar
    name: File finish
    order: [file.name]
    tessera:
      calendar: { date: note.start, end: file.mtime, day: 2026-05-06 }
`,
  });
  await openFile(page, 'Read-only.base');
  for (const name of ['Formula finish', 'File finish']) {
    await page.getByRole('tab', { name }).click();
    const tour = calendar(page).locator('.db-cal-entry.is-readonly').getByRole('button', { name: 'Tour', exact: true }).first();
    await expect(tour).toBeVisible();
    await expect(calendar(page).getByRole('button', { name: 'Edit end date for Tour' })).toHaveCount(0);
    await drag(page, tour, cell(page, '2026-05-12'), { x: 35, y: 18 });
    await expect(page.getByText('The end date is read-only.').first()).toBeVisible();
    expect(await read(page, 'Tours/Tour.md')).toBe(before);
  }
  await calendar(page).getByRole('button', { name: 'No date 1' }).click();
  await expect(entry(page, 'Choice')).toBeVisible();
  await drag(page, entry(page, 'Choice'), cell(page, '2026-05-12'), { x: 35, y: 18 });
  await expect(page.getByText('Calendar edits require a single date per property.').first()).toBeVisible();
  expect(await read(page, 'Tours/Choice.md')).toBe(list);
});

test('creates a note by clicking a time for a nested datetime property', async ({ app: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-05-06T12:00:00Z'));
  await boot(page);
  await seed(page, {
    'Sessions/Existing.md': '---\nschedule:\n  starts: 2026-05-06T10:30\n---\n# Existing\n',
    'Sessions.base': `filters: { and: ['file.inFolder("Sessions")', 'file.ext == "md"'] }
views:
  - type: calendar
    name: Sessions
    order: [file.name]
    tessera:
      calendar: { date: note.schedule.starts, day: 2026-05-06, mode: day }
`,
  });
  await openFile(page, 'Sessions.base');
  await expect(entry(page, 'Existing')).toBeVisible();
  const grid = calendar(page).locator('.db-cal-time-day');
  const box = (await grid.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height * 9.5 / 24);
  await expect.poll(() => read(page, 'Sessions/Untitled.md').catch(() => '')).toMatch(/schedule:\n +starts: 2026-05-06T09:30/);
});

test('offers the same empty-view actions in Board and Calendar', async ({ app: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seed(page, {
    'Empty views.base': `filters: 'file.inFolder("Unscheduled sessions")'
views:
  - type: kanban
    name: Board
    groupBy: { property: note.status }
    order: [file.name]
  - type: calendar
    name: Calendar
    order: [file.name]
    tessera:
      calendar: { date: note.start }
`,
  });
  await openFile(page, 'Empty views.base');
  for (const name of ['Board', 'Calendar']) {
    await page.getByRole('tab', { name, exact: true }).click();
    const empty = page.locator('.db-content .db-state');
    await expect(empty).toContainText('No pages match the filters of this view');
    await expect(empty.getByRole('button', { name: 'New page' })).toBeVisible();
    await expect(empty.getByRole('button', { name: 'Add a filter' })).toBeVisible();
  }
});

test('reviews the calendar in the built-in themes', async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await festival(page);
  await page.mouse.move(24, 400);
  await page.evaluate(() => {
    window.__tessera!.workspace.toggleSidebar('right', false);
  });
  for (const skin of ['builtin:mosaic', '', 'builtin:editorial', 'builtin:instrument']) {
    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, skin, scheme);
      for (const [width, height] of [[1440, 900], [900, 700]]) {
        await page.setViewportSize({ width, height });
        await expect(calendar(page).locator('.db-cal-month')).toBeVisible();
        await expect(calendar(page).locator('.db-cal-toolbar')).toBeInViewport();
        expect(await calendar(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        const contrast = await calendar(page).evaluate((el) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          const luminance = (color: string) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((channel) => {
              const s = channel / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const today = el.querySelector('[aria-current="date"]')!;
          const pairs = [
            [today, today],
            ...Array.from(el.querySelectorAll('.db-cal-entry-title, .db-cal-entry-time'), (text) => [text, text.closest('.db-cal-entry')!]),
          ];
          return Math.min(...pairs.map(([text, surface]) => {
            const a = luminance(getComputedStyle(text).color);
            const b = luminance(getComputedStyle(surface).backgroundColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          }));
        });
        expect(contrast, `${skin || 'plain'} ${scheme} at ${width}px`).toBeGreaterThanOrEqual(4.5);
        if (width === 900) {
          const narrow = calendar(page).locator('.db-cal-entry.is-narrow-month').filter({ hasText: 'Lantern workshop' });
          await expect(narrow.locator('.db-cal-entry-name')).toBeVisible();
          await expect(narrow.locator('.db-cal-entry-time')).toHaveCount(0);
        }
        if (skin === 'builtin:mosaic') await page.screenshot({ path: info.outputPath(`calendar-mosaic-${scheme}-month-${width}x${height}.png`), animations: 'disabled' });
      }
    }
  }
  for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, 'builtin:mosaic', scheme);
    for (const [width, height] of [[1440, 900], [900, 700]]) {
      await page.setViewportSize({ width, height });
      await mode(page, 'Month').click();
      await expect(calendar(page).locator('.db-cal-month')).toBeVisible();
      for (const name of ['Week', 'Day', 'Agenda']) {
        await mode(page, name).click();
        await page.mouse.move(24, 400);
        await expect(calendar(page).locator('.db-cal-stage')).toHaveAttribute('data-calendar-mode', name.toLowerCase());
        await page.screenshot({ path: info.outputPath(`calendar-mosaic-${scheme}-${name.toLowerCase()}-${width}x${height}.png`), animations: 'disabled' });
      }
    }
  }
});
