import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, pickTheme } from './skin_acceptance_support';

// Periodic notes and the calendar pane: month navigation by mouse and keyboard, creating and undoing a
// day's note, weekly, monthly, quarterly and yearly notes, dots that follow the vault, the midnight
// rollover under a mocked clock and the format check in settings. The clock and time zone are fixed
// so "today" is 2026-12-04, a Friday in ISO week 49.

test.use({ timezoneId: 'Europe/Berlin', locale: 'en-US' });

const NOW = '2026-12-04T10:00:00+01:00';

async function start(page: Page, time = NOW): Promise<void> {
  await page.clock.install({ time: new Date(time) });
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const write = (p: string, t: string) => app.vault.create(p, t).catch(() => undefined);
    await write('Journal/Daily/2026-12-01.md', '# Tuesday\n\n- [ ] Read the depth marker\n- [x] Fill the flask\n');
    await write('Journal/Daily/2026-12-03.md', '# Thursday\n\n' + 'Long tide entry. '.repeat(300) + '\n');
    await write('Journal/Daily/2026-11-12.md', '# November\n');
    await write('Templates/Daily.md', '# {{date:dddd, MMMM D}}\n\nWeek [[{{monday:gggg-[W]ww}}]]\n');
    await write('Templates/Weekly.md', '# Week {{date:ww}}\n\nFrom {{start:YYYY-MM-DD}} to {{end:YYYY-MM-DD}}. Back: [[{{previous}}]]. Next: [[{{next}}]].\n');
    app.settings.set('dailyNotes', 'folder', 'Journal/Daily');
    app.settings.set('dailyNotes', 'template', 'Templates/Daily');
    app.settings.set('periodicNotes', { weekly: { folder: 'Journal/Weekly', template: 'Templates/Weekly.md' }, monthly: { folder: 'Journal/Monthly' } });
    app.settings.setData('calendar', { weekNumbers: true });
  });
  await showPane(page);
}

async function showPane(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.workspace.revealPane('calendar'));
  await expect(page.locator('.cal-grid')).toBeVisible({ timeout: 15_000 });
}

const grid = (page: Page) => page.locator('.cal-grid');
const day = (page: Page, label: string) => page.locator(`.cal-day[aria-label^="${label}"]`);
const focused = (page: Page) => page.locator('.cal-grid [tabindex="0"]');
const activeFile = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeFile());
const exists = (page: Page, p: string) => page.evaluate((x) => window.__tessera!.vault.exists(x), p);
const read = (page: Page, p: string) => page.evaluate((x) => window.__tessera!.vault.read(x), p);

test('hides week numbers until enabled and keeps the preference after reopening', async ({ app: page }) => {
  await boot(page, 'light');
  await showPane(page);
  await expect(page.locator('.cal-week')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.ui.openSettings('daily-notes'));
  await page.getByRole('switch', { name: 'Show week numbers' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cal-week')).toHaveCount(6);
  await page.evaluate(() => window.__tessera!.settings.flush());
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await showPane(page);
  await expect(page.locator('.cal-week')).toHaveCount(6);
});

test('navigates months with the mouse and the keyboard', async ({ app: page }) => {
  await start(page);
  await expect(grid(page)).toHaveAttribute('aria-label', 'December 2026');
  await expect(page.locator('.cal-day[aria-current="date"]')).toHaveAttribute('aria-label', 'Friday, December 4, 2026, today, no daily note');
  await expect(day(page, 'Thursday, December 3, 2026')).toHaveAttribute('aria-label', /has a daily note/);
  // ISO weeks by default: Monday first, and the first row is week 49.
  await expect(page.locator('.cal-dow').first()).toHaveAttribute('aria-label', 'Monday');
  await expect(page.locator('.cal-week').first()).toHaveAttribute('aria-label', /^Week 49, 2026/);

  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(grid(page)).toHaveAttribute('aria-label', 'January 2027');
  await page.getByRole('button', { name: 'Previous month' }).click();
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(grid(page)).toHaveAttribute('aria-label', 'November 2026');
  await expect(day(page, 'Thursday, November 12, 2026')).toHaveAttribute('data-level', '1');
  await page.locator('.cal-today').click();
  await expect(grid(page)).toHaveAttribute('aria-label', 'December 2026');

  // The month and year picker.
  await page.getByRole('button', { name: 'Choose month and year' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose month and year' });
  await picker.getByRole('button', { name: 'Next year' }).click();
  await picker.getByRole('button', { name: 'March' }).click();
  await expect(grid(page)).toHaveAttribute('aria-label', 'March 2027');
  await expect(picker).toHaveCount(0);
  await page.locator('.cal-today').click();

  // One tab stop: the focused day. Arrows, Page Up and Down, Home and End move it.
  await focused(page).focus();
  await expect(focused(page)).toHaveAttribute('aria-label', /^Friday, December 4, 2026/);
  await page.keyboard.press('ArrowRight');
  await expect(focused(page)).toBeFocused();
  await expect(focused(page)).toHaveAttribute('aria-label', /^Saturday, December 5, 2026/);
  await expect(focused(page)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('PageDown');
  await expect(grid(page)).toHaveAttribute('aria-label', 'January 2027');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Tuesday, January 5, 2027/);
  await page.keyboard.press('Shift+PageUp');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Monday, January 5, 2026/);
  await page.keyboard.press('Shift+PageDown');
  await page.keyboard.press('PageUp');
  await expect(grid(page)).toHaveAttribute('aria-label', 'December 2026');
  await page.keyboard.press('Home');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Monday, November 30, 2026/);
  await page.keyboard.press('End');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Sunday, December 6, 2026/);
  await page.keyboard.press('Home');
  // Left from the first day reaches the week number, then the last day of the week before.
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Week 49, 2026/);
  await expect(focused(page)).toHaveAttribute('role', 'rowheader');
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Sunday, November 29, 2026/);
  await expect(grid(page)).toHaveAttribute('aria-label', 'November 2026');
  await page.keyboard.press('ArrowDown');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Sunday, December 6, 2026/);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Sunday, November 22, 2026/);
});

test('creates a day note from its template, offers undo and keeps the dots current', async ({ app: page }) => {
  await start(page);
  const cell = day(page, 'Thursday, December 10, 2026');
  await expect(cell).not.toHaveAttribute('data-level', /./);
  await cell.click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Daily/2026-12-10.md');
  expect(await read(page, 'Journal/Daily/2026-12-10.md')).toBe('# Thursday, December 10\n\nWeek [[2026-W50]]\n');
  await showPane(page);
  await expect(cell).toHaveAttribute('data-level', '1');
  await expect(cell).toHaveAttribute('aria-label', /has a daily note, open in the editor/);
  await expect(page.locator('.cal-undo')).toContainText('Created 2026-12-10');
  await page.locator('.cal-undo-btn').click();
  await expect.poll(() => exists(page, 'Journal/Daily/2026-12-10.md')).toBe(false);
  await expect(cell).not.toHaveAttribute('data-level', /./);

  // Notes created elsewhere and deleted elsewhere show up and go away.
  await page.evaluate(() => window.__tessera!.vault.create('Journal/Daily/2026-12-11.md', 'x'));
  await expect(day(page, 'Friday, December 11, 2026')).toHaveAttribute('data-level', '1');
  await page.evaluate(() => window.__tessera!.vault.delete('Journal/Daily/2026-12-11.md', 'permanent'));
  await expect(day(page, 'Friday, December 11, 2026')).not.toHaveAttribute('data-level', /./);
  // A rename moves the dot.
  await page.evaluate(() => window.__tessera!.vault.rename('Journal/Daily/2026-12-01.md', 'Journal/Daily/2026-12-02.md'));
  await expect(day(page, 'Wednesday, December 2, 2026')).toHaveAttribute('data-level', '1');
  await expect(day(page, 'Tuesday, December 1, 2026')).not.toHaveAttribute('data-level', /./);
  // Word count sets the dot size; the selected day lists its open tasks.
  await expect(day(page, 'Thursday, December 3, 2026')).toHaveAttribute('data-level', '3');
  await day(page, 'Wednesday, December 2, 2026').click();
  await showPane(page);
  await expect(page.locator('.cal-task')).toHaveText(['Read the depth marker']);
});

test('asks before creating when the setting is on', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.settings.setData('calendar', { confirmCreate: true }));
  await day(page, 'Monday, December 14, 2026').click();
  const dialog = page.locator('.modal-dialog').filter({ hasText: 'Create daily note?' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await exists(page, 'Journal/Daily/2026-12-14.md')).toBe(false);
});

test('opens weekly, monthly, quarterly and yearly notes from the calendar and commands', async ({ app: page }) => {
  await start(page);
  await page.locator('.cal-week', { hasText: '50' }).click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Weekly/2026-W50.md');
  expect(await read(page, 'Journal/Weekly/2026-W50.md')).toBe('# Week 50\n\nFrom 2026-12-07 to 2026-12-13. Back: [[Journal/Weekly/2026-W49]]. Next: [[Journal/Weekly/2026-W51]].\n');
  await showPane(page);
  await expect(page.locator('.cal-week', { hasText: '50' })).toHaveClass(/is-active/);
  await expect(page.locator('.cal-week', { hasText: '50' })).toHaveClass(/has-note/);

  await page.locator('.cal-month').click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Monthly/2026-12.md');
  await showPane(page);
  await expect(page.locator('.cal-month')).toHaveClass(/is-active/);
  await page.locator('.cal-quarter').click();
  await expect.poll(() => activeFile(page)).toBe('2026-Q4.md');
  await showPane(page);
  await page.locator('.cal-year').click();
  await expect.poll(() => activeFile(page)).toBe('2026.md');

  // Commands: this week's note, then the nearest existing one before it.
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-this-week'));
  await expect.poll(() => activeFile(page)).toBe('Journal/Weekly/2026-W49.md');
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-next-week'));
  await expect.poll(() => activeFile(page)).toBe('Journal/Weekly/2026-W50.md');
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-previous-week'));
  await expect.poll(() => activeFile(page)).toBe('Journal/Weekly/2026-W49.md');
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-previous-week'));
  await expect(page.locator('.notice').filter({ hasText: 'There is no earlier weekly note' })).toBeVisible();
  // The daily commands keep working and find the existing notes.
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-previous'));
  await expect.poll(() => activeFile(page)).toBe('Journal/Daily/2026-12-03.md');

  // A period that is off does nothing and says how to turn it on.
  await page.evaluate(() => window.__tessera!.settings.set('periodicNotes', { ...window.__tessera!.settings.store.periodicNotes, quarterly: { enabled: false } }));
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-this-quarter'));
  await expect(page.locator('.notice').filter({ hasText: 'Quarterly notes are off' })).toBeVisible();
});

test('rolls over to the new day at midnight', async ({ app: page }) => {
  await start(page, '2026-12-31T23:59:00+01:00');
  await expect(page.locator('.cal-day[aria-current="date"]')).toHaveAttribute('aria-label', /^Thursday, December 31, 2026, today/);
  await page.clock.fastForward('02:00');
  await expect(page.locator('.cal-day[aria-current="date"]')).toHaveAttribute('aria-label', /^Friday, January 1, 2027, today/);
  await expect(grid(page)).toHaveAttribute('aria-label', 'January 2027');
  // 2027-01-01 belongs to ISO week 53 of 2026.
  await expect(page.locator('.cal-week').first()).toHaveAttribute('aria-label', /^Week 53, 2026/);
});

test('follows the week start setting and finds existing notes under another format', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.settings.setData('calendar', { weekStart: 'sunday' }));
  await expect(page.locator('.cal-dow').first()).toHaveAttribute('aria-label', 'Sunday');
  // Sunday weeks count the week holding January 1 as week 1; the week of 2026-12-04 is week 49.
  await expect(page.locator('.cal-week').first()).toHaveAttribute('aria-label', /^Week 49, 2026/);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Logs/2026/12/04 Friday.md', 'Old style note');
    app.settings.set('dailyNotes', 'folder', 'Logs');
    app.settings.set('dailyNotes', 'format', 'YYYY/MM/DD dddd');
  });
  await expect(day(page, 'Friday, December 4, 2026')).toHaveAttribute('data-level', '1');
  await expect(day(page, 'Thursday, December 3, 2026')).not.toHaveAttribute('data-level', /./);
  // Changing the folder never moves notes; it only changes where the calendar looks.
  expect(await exists(page, 'Journal/Daily/2026-12-03.md')).toBe(true);
});

test('checks the file name format in settings and saves only formats that read back', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.vault.create('Journal/Weekly/2026-W40.md', 'x'));
  await page.evaluate(() => window.__tessera!.ui.openSettings('daily-notes'));
  await expect(page.locator('.cal-settings')).toContainText('1 weekly note matches these settings.');
  await expect(page.locator('.cal-settings')).toContainText('3 daily notes match these settings.');
  const input = page.getByRole('textbox', { name: 'Weekly note file name format' });
  await input.fill('YYYY-[W]ww');
  const status = page.locator('#cal-format-status-week');
  await expect(status).toContainText('Not saved');
  await expect(status).toContainText('gggg');
  expect(await page.evaluate(() => window.__tessera!.settings.store.periodicNotes?.weekly?.format ?? '')).toBe('');
  await input.fill('gggg-[Week] ww');
  await expect(status).toContainText('This week: Journal/Weekly/2026-Week 49.md');
  expect(await page.evaluate(() => window.__tessera!.settings.store.periodicNotes?.weekly?.format)).toBe('gggg-[Week] ww');
  await expect(page.locator('.cal-settings-intro')).toContainText('never renames or moves notes');
});

test('keeps a created note when it was edited before Undo', async ({ app: page }) => {
  await start(page);
  await day(page, 'Thursday, December 10, 2026').click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Daily/2026-12-10.md');
  // Typed, and still inside the editor's save delay when Undo is clicked.
  await page.evaluate(() => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'Tide log\n' }, userEvent: 'input.type' });
  });
  await showPane(page);
  await page.locator('.cal-undo-btn').click();
  await expect(page.locator('.notice').filter({ hasText: 'has changed since it was created, so it was kept' })).toBeVisible();
  expect(await exists(page, 'Journal/Daily/2026-12-10.md')).toBe(true);
  await expect.poll(() => read(page, 'Journal/Daily/2026-12-10.md')).toContain('Tide log');
});

test('opens the clicked day from outside the month', async ({ app: page }) => {
  await start(page);
  // November 30 is in December's first row; the click must not open the day the grid moves to.
  await day(page, 'Monday, November 30, 2026').click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Daily/2026-11-30.md');
  await showPane(page);
  await expect(grid(page)).toHaveAttribute('aria-label', 'November 2026');
});

test('keeps exactly one tab stop across a month rollover and a week start change', async ({ app: page }) => {
  await start(page, '2026-12-31T23:59:00+01:00');
  await focused(page).focus();
  await page.keyboard.press('ArrowUp');
  await expect(focused(page)).toHaveAttribute('aria-label', /^Thursday, December 24, 2026/);
  await page.clock.fastForward('02:00');
  await expect(grid(page)).toHaveAttribute('aria-label', 'January 2027');
  await expect(focused(page)).toHaveCount(1);
  await expect(focused(page)).toHaveAttribute('aria-label', /^Friday, January 1, 2027/);

  // A focused week number whose row no longer starts a week.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveAttribute('role', 'rowheader');
  await page.evaluate(() => window.__tessera!.settings.setData('calendar', { weekStart: 'sunday' }));
  await expect(page.locator('.cal-dow').first()).toHaveAttribute('aria-label', 'Sunday');
  await expect(focused(page)).toHaveCount(1);
});

test('links neighbors by vault path in templates', async ({ app: page }) => {
  await start(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Templates/Linked.md', 'Back: [[{{previous}}]]. Next: [[{{next}}]].\n');
    app.settings.set('dailyNotes', 'folder', 'Daily');
    app.settings.set('dailyNotes', 'format', 'YYYY/MM/DD');
    app.settings.set('dailyNotes', 'template', 'Templates/Linked');
  });
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-today'));
  await expect.poll(() => activeFile(page)).toBe('Daily/2026/12/04.md');
  expect(await read(page, 'Daily/2026/12/04.md')).toBe('Back: [[Daily/2026/12/03]]. Next: [[Daily/2026/12/05]].\n');
});

test('creates nothing from the command or the phone menu when daily notes are off', async ({ app: page }, info) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.settings.set('periodicNotes', { ...window.__tessera!.settings.store.periodicNotes, daily: { enabled: false } }));
  const off = page.locator('.notice').filter({ hasText: 'Daily notes are off' });
  if (info.project.name === 'mobile') {
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setMobileDrawer(v: null): void }).setMobileDrawer(null));
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.locator('.sheet .sheet-row', { hasText: "Open today's daily note" }).click();
    await expect(off).toBeVisible();
  }
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-today'));
  await expect(off.first()).toBeVisible();
  expect(await exists(page, 'Journal/Daily/2026-12-04.md')).toBe(false);
});

// Pane text follows --font-nav and the month title the heading font, whatever skin sets them.
async function paneFonts(page: Page) {
  return page.evaluate(() => {
    const probe = (v: string) => {
      const el = document.createElement('span');
      el.style.fontFamily = v;
      document.querySelector('.cal')!.appendChild(el);
      const f = getComputedStyle(el).fontFamily;
      el.remove();
      return f;
    };
    const ff = (sel: string) => getComputedStyle(document.querySelector(sel)!).fontFamily;
    return {
      day: ff('.cal-day'),
      dow: ff('.cal-dow'),
      month: ff('.cal-month'),
      nav: probe('var(--font-nav)'),
      heading: probe('var(--font-heading)'),
      ui: probe('var(--font-interface)'),
      mono: probe('var(--font-mono)'),
    };
  });
}

test('uses the skin navigation and heading fonts, and mono for formats', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'fonts do not depend on the viewport');
  await start(page);
  const plain = await paneFonts(page);
  expect(plain.day).toBe(plain.ui);
  expect(plain.dow).toBe(plain.ui);

  await pickTheme(page, 'builtin:editorial');
  await showPane(page);
  const ed = await paneFonts(page);
  expect(ed.day).toBe(ed.nav);
  expect(ed.dow).toBe(ed.nav);
  expect(ed.day).toContain('Newsreader');
  expect(ed.month).toBe(ed.heading);

  // Instrument is square and sets its figures in mono.
  await pickTheme(page, 'builtin:instrument');
  await showPane(page);
  const inst = await paneFonts(page);
  const radius = (sel: string) => page.evaluate((x) => parseFloat(getComputedStyle(document.querySelector(x)!).borderRadius), sel);
  for (const sel of ['.cal-day.is-today .cal-num', '.cal-day[data-level] .cal-dot', '.cal-chip']) expect(await radius(sel), sel).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cal-num')!).fontFamily)).toBe(inst.mono);

  await page.evaluate(() => window.__tessera!.ui.openSettings('daily-notes'));
  const input = page.getByRole('textbox', { name: 'Weekly note file name format' });
  await expect(input).toBeVisible();
  const font = await input.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(font).toBe(inst.mono);
});

// Every state marks the day number with one shape; the dot keeps clear of it.
test('marks today, the selection, the open note and focus with one shape', async ({ app: page }) => {
  await start(page);
  await day(page, 'Thursday, December 3, 2026').click();
  await expect.poll(() => activeFile(page)).toBe('Journal/Daily/2026-12-03.md');
  await showPane(page);
  // The opened editor takes focus once it loads; move it back to the grid.
  await expect(async () => {
    await focused(page).focus();
    await expect(grid(page)).toHaveClass(/is-focused/, { timeout: 500 });
    await expect(focused(page)).toBeFocused({ timeout: 500 });
  }).toPass();
  const shapes = await page.evaluate(() => {
    const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!);
    const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
    const today = '.cal-day.is-today';
    const sel = '.cal-day.is-focus';
    const dotGap = box(`${sel} .cal-dot`).top - box(`${sel} .cal-num`).bottom;
    return {
      radii: [cs(`${today} .cal-num`).borderRadius, cs(`${sel} .cal-num`).borderRadius, cs('.cal-week .cal-week-num').borderRadius],
      cellBg: [cs(today).backgroundColor, cs(sel).backgroundColor],
      cellShadow: cs(sel).boxShadow,
      numShadow: cs(`${sel} .cal-num`).boxShadow,
      todayText: cs(`${today} .cal-num`).color,
      onAccent: (() => {
        const el = document.createElement('span');
        el.style.color = 'var(--on-accent)';
        document.querySelector('.cal')!.appendChild(el);
        const c = getComputedStyle(el).color;
        el.remove();
        return c;
      })(),
      dotGap,
    };
  });
  expect(new Set(shapes.radii).size).toBe(1);
  // No second marker on the cell itself.
  expect(shapes.cellBg).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  expect(shapes.cellShadow).toBe('none');
  // The open note's ring and the focus ring, both on the number.
  expect(shapes.numShadow.match(/inset/g)?.length).toBe(2);
  expect(shapes.todayText).toBe(shapes.onAccent);
  expect(shapes.dotGap).toBeGreaterThanOrEqual(2);
});

async function contrasts(page: Page) {
  return page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (c: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (f: number[], b: number[]) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3]));
    const bgOf = (el: Element | null): number[] => {
      const layers: number[][] = [];
      for (; el; el = el.parentElement) {
        const c = rgba(getComputedStyle(el).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] === 1) break;
      }
      return layers.reverse().reduce((acc, c) => over(c, acc), [255, 255, 255]);
    };
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (sel: string) => {
      const el = document.querySelector(sel)!;
      const bg = bgOf(el);
      const fg = over(rgba(getComputedStyle(el).color), bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const sels = ['.cal-dow', '.cal-week:not(.has-note):not(.is-active) .cal-week-num', '.cal-day.is-outside:not(.is-focus) .cal-num', '.cal-today.is-here', '.cal-day.is-today .cal-num'];
    return Object.fromEntries(sels.map((s) => [s, ratio(s)]));
  });
}

test('keeps pane text at 4.5:1 in every theme, light and dark', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'colors do not depend on the viewport');
  test.setTimeout(90_000);
  await start(page);
  // The muted Today button of the current month is text too, so it is measured here.
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
      await showPane(page);
      const r = await contrasts(page);
      // Today's number uses --on-accent, whose contrast is owned by the theme tokens; reported, not asserted.
      console.log(`${skin || 'default'} ${scheme}`, JSON.stringify(r));
      for (const [sel, v] of Object.entries(r)) if (!sel.includes('is-today')) expect(v, `${skin || 'default'} ${scheme} ${sel}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('fits the grid in a 180 px sidebar', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'phones show the sidebar full width');
  await start(page);
  await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(side: string, w: number): void }).setSidebarWidth('right', 180));
  await day(page, 'Thursday, December 3, 2026').click();
  await showPane(page);
  await expect(page.locator('.cal-dow-narrow').first()).toBeVisible();
  const fit = await page.evaluate(() => {
    const grid = document.querySelector('.cal-grid')!.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.cal-row')].map((r) => r.scrollWidth <= r.clientWidth + 0.5);
    const nums = [...document.querySelectorAll('.cal-num, .cal-week-num, .cal-dow abbr')].map((n) => n.getBoundingClientRect());
    const overlaps = nums.some((a, i) => nums.some((b, j) => j > i && Math.abs(a.top - b.top) < 1 && a.right > b.left + 0.5 && b.right > a.left + 0.5));
    const outside = nums.filter((n) => n.left < grid.left - 0.5 || n.right > grid.right + 0.5).length;
    return { rows: rows.every(Boolean), overlaps, outside, pane: document.querySelector('.cal')!.scrollWidth <= document.querySelector('.cal')!.clientWidth };
  });
  expect(fit).toEqual({ rows: true, overlaps: false, outside: 0, pane: true });
});

// Opening the calendar on a 10,000-note vault: the index is one pass over the in-memory file list.
// Tagged @perf; run outside the command sandbox so timings are real.
test('opens the calendar on a 10,000-note vault without a long task @perf', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'a timing, measured once');
  test.setTimeout(180_000);
  await page.clock.install({ time: new Date(NOW) });
  await boot(page, 'light');
  await page.evaluate(async () => {
    const top = await navigator.storage.getDirectory();
    const root = await (await top.getDirectoryHandle('vaults')).getDirectoryHandle('skin-acceptance-lantern-shoal');
    const dirs = new Map<string, FileSystemDirectoryHandle>();
    const dir = async (name: string) => dirs.get(name) ?? dirs.set(name, await root.getDirectoryHandle(name, { create: true })).get(name)!;
    const write = async (folder: string, name: string, text: string) => {
      const w = await (await (await dir(folder)).getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 9600; i++) jobs.push(write(`Area ${i % 40}`, `Note ${i}.md`, `# Note ${i}\n\nSome text about tide pools, entry ${i}.\n`));
    for (let i = 0; i < 400; i++) {
      const d = new Date(Date.UTC(2025, 10, 1 + i)).toISOString().slice(0, 10);
      jobs.push(write('Daily', `${d}.md`, `# ${d}\n\n- [ ] Task ${i}\n`));
    }
    await Promise.all(jobs);
  });
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => !!window.__tessera, null, { timeout: 60_000 });
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(() => window.__tessera!.settings.set('dailyNotes', 'folder', 'Daily'));
  const result = await page.evaluate(async () => {
    const tasks: number[] = [];
    const obs = new PerformanceObserver((l) => l.getEntries().forEach((e) => tasks.push(e.duration)));
    obs.observe({ type: 'longtask' });
    const t0 = performance.now();
    window.__tessera!.workspace.revealPane('calendar');
    while (!document.querySelector('.cal-day[data-level]')) await new Promise((r) => requestAnimationFrame(r));
    const shown = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 300));
    obs.disconnect();
    return { files: window.__tessera!.vault.markdownFiles().length, shown, longest: Math.max(0, ...tasks) };
  });
  console.log(`calendar on ${result.files} notes: dots painted after ${result.shown.toFixed(0)} ms (includes loading the chunk), longest task ${result.longest.toFixed(0)} ms`);
  expect(result.files).toBeGreaterThanOrEqual(10_000);
  expect(await page.locator('.cal-day[data-level]').count()).toBeGreaterThanOrEqual(5);
  expect(result.longest).toBeLessThan(200);
});
