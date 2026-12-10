import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed } from './databases_helpers';

test.use({ timezoneId: 'UTC' });

const base = `filters:
  and:
    - file.inFolder("Date preservation")
    - file.ext == "md"
views:
  - type: table
    name: Dates
    order:
      - file.name
      - due
      - meeting
    tessera:
      columnTypes:
        due: date
        meeting: datetime
`;
const note = (meeting: string) => `---\ndue: 2026-12-04 # keep the date\nmeeting: ${meeting} # keep the timestamp\n---\nInvented meeting notes.\n`;
const picker = (page: Page) => page.getByRole('dialog', { name: 'Choose a date' });
type Surface = 'live' | 'database';

async function setup(page: Page, files: Record<string, string>, system = false) {
  await boot(page);
  await seed(page, { ...files, 'Date preservation.base': base });
  await page.evaluate((system) => {
    const settings = window.__tessera!.settings;
    settings.set('editor', 'properties', 'visible');
    settings.set('editor', 'dateFormat', system ? '' : 'YYYY-MM-DD');
    settings.set('editor', 'dateTimeFormat', system ? '' : 'YYYY-MM-DD HH:mm');
  }, system);
}

async function edit(page: Page, surface: Surface, path: string, key: 'due' | 'meeting') {
  if (surface === 'database') {
    await openFile(page, 'Date preservation.base');
    await page.locator(`.db-tr[data-path="${path}"] .db-td[data-col="${key}"]`).dblclick();
  } else {
    await page.evaluate(({ path, mode }) => window.__tessera!.workspace.openFile(path, { state: { mode } }), { path, mode: surface });
    const block = page.locator(`.md-view[data-mode="${surface}"] .pp`).first();
    await block.getByRole('button', { name: key === 'due' ? 'Edit date' : 'Edit date and time', exact: true }).click();
  }
  await expect(picker(page)).toBeVisible();
  return picker(page).getByRole('textbox', { name: key === 'due' ? 'Date' : 'Date and time', exact: true });
}

for (const surface of ['live', 'database'] as const) {
  test(`Apply preserves timestamps and invalid stored text in ${surface}`, async ({ app: page }) => {
    const values = ['2026-12-04T14:30:00', '2026-12-04 14:30:45.123456', '2026-12-04T14:30:45Z', '2026-12-04T14:30:45+05:30', '2026-12-04T14:30-0800', '2026-12-04T14:30:99'];
    const files = Object.fromEntries(values.map((value, i) => [`Date preservation/Meeting ${i}.md`, note(value)]));
    await setup(page, files);
    for (const [i, value] of values.entries()) {
      const path = `Date preservation/Meeting ${i}.md`;
      const input = await edit(page, surface, path, 'meeting');
      if (i === values.length - 1) await expect(input).toHaveValue(value);
      else await expect(input).toHaveValue(/2026-12-04 \d{2}:\d{2}/);
      await picker(page).getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(picker(page)).toHaveCount(0);
      await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.save?.());
      expect(await read(page, path)).toBe(files[path]);
    }

    const path = 'Date preservation/Meeting 5.md';
    const input = await edit(page, surface, path, 'meeting');
    await input.fill('2026-02-30T14:30');
    await input.press('Enter');
    await expect(picker(page).getByRole('alert')).toBeVisible();
    expect(await read(page, path)).toBe(files[path]);
    await input.fill('2026-12-05T16:45');
    await input.press('Enter');
    await expect.poll(() => read(page, path)).toBe(files[path].replace(values[5], '2026-12-05T16:45'));
    await edit(page, surface, path, 'meeting');
    await picker(page).getByRole('button', { name: 'Clear', exact: true }).click();
    await expect.poll(() => read(page, path)).toBe(surface === 'database'
      ? files[path].replace(`meeting: ${values[5]} # keep the timestamp\n`, '')
      : files[path].replace(values[5], 'null'));
  });
}

for (const locale of ['th-TH', 'ar-EG', 'ko-KR']) test.describe(`system date format in ${locale}`, () => {
  test.use({ locale, timezoneId: 'UTC' });

  for (const surface of ['live', 'database'] as const) test(`preserves and edits Gregorian dates in ${surface}`, async ({ app: page }) => {
    const path = 'Date preservation/Locale.md';
    const original = note('2026-12-04T14:30:00');
    await setup(page, { [path]: original }, true);
    for (const key of ['due', 'meeting'] as const) {
      const input = await edit(page, surface, path, key);
      await expect(input).toHaveValue(/2026/);
      expect(await input.inputValue()).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/);
      await picker(page).getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(picker(page)).toHaveCount(0);
      await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.save?.());
      expect(await read(page, path)).toBe(original);
    }
    let expected = original;
    for (const key of ['due', 'meeting'] as const) {
      const input = await edit(page, surface, path, key);
      await input.fill((await input.inputValue()).replace('2026', '2027'));
      await input.press('Enter');
      expected = expected.replace(`${key}: 2026-12-04${key === 'meeting' ? 'T14:30:00' : ''}`, `${key}: 2027-12-04${key === 'meeting' ? 'T14:30' : ''}`);
      await expect.poll(() => read(page, path)).toBe(expected);
      // The table re-evaluates up to 200 ms after a write and remounts the row, which would close
      // an editor opened before then; wait for the row to show the new value.
      if (surface === 'database') await expect(page.locator(`.db-tr[data-path="${path}"] .db-td[data-col="${key}"]`)).toContainText('2027');
    }
  });

  test('displays Gregorian dates in reading view without changing the note', async ({ app: page }) => {
    const path = 'Date preservation/Reading.md';
    const original = note('2026-12-04T14:30:00');
    await setup(page, { [path]: original }, true);
    await page.evaluate((path) => window.__tessera!.workspace.openFile(path, { state: { mode: 'reading' } }), path);
    const block = page.locator('.md-view[data-mode="reading"] .md-reading-properties .pp').first();
    for (const name of ['Edit date', 'Edit date and time']) {
      const field = block.getByRole('button', { name, exact: true });
      await expect(field).toBeDisabled();
      await expect(field).toHaveText(/2026/);
      expect(await field.textContent()).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/);
    }
    expect(await read(page, path)).toBe(original);
  });
});

for (const surface of ['live', 'database'] as const) test(`clicking the date trigger again closes the picker in ${surface}`, async ({ app: page }) => {
  const path = 'Date preservation/Toggle.md';
  const original = note('2026-12-04T14:30:00');
  await setup(page, { [path]: original });
  for (const key of ['due', 'meeting'] as const) {
    await edit(page, surface, path, key);
    const trigger = surface === 'live'
      ? page.getByRole('button', { name: key === 'due' ? 'Edit date' : 'Edit date and time', exact: true }).first()
      : page.locator(`.db-tr[data-path="${path}"] .db-td[data-col="${key}"]`);
    await trigger.click();
    await expect(picker(page)).toHaveCount(0);
    if (surface === 'live') await expect(trigger).toBeFocused();
    else await expect(trigger).toHaveAttribute('aria-selected', 'true');
    expect(await read(page, path)).toBe(original);
  }
});
