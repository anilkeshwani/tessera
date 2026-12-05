import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, seed, reveal } from './panes_harness';

const NOTE = `---
tags: [studio, planning]
due: 2026-12-04 # keep this comment
meeting: 2026-12-04T14:30
status: draft
owner: Mira
details:
  reviewed: 2026-12-03
---
First body line.

${Array.from({ length: 100 }, (_, i) => `Paragraph ${i}. Synthetic text for scroll anchoring.\n`).join('\n')}`;
const base = (type: string) => `filters:\n  and:\n    - file.inFolder("Display")\n    - file.ext == "md"\nviews:\n  - type: ${type === 'board' ? 'kanban' : type}\n    name: Dates\n${type === 'board' ? '    groupBy:\n      property: status\n' : ''}    order:\n      - file.name\n      - due\n      - meeting\n`;
const open = (page: Page, mode = 'live', file = 'Display/Example.md') => page.evaluate(({ mode, file }) => window.__tessera!.workspace.openFile(file, { state: { mode } }), { mode, file });
const block = (page: Page) => page.locator('.md-view[data-mode="live"] .lp-properties .pp, .md-view[data-mode="reading"] .md-reading-properties .pp').first();
const read = (page: Page) => page.evaluate(() => window.__tessera!.vault.read('Display/Example.md'));
const toggle = (page: Page) => block(page).getByRole('button', { name: 'Toggle properties', exact: true });

async function contrast(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((elements) => {
    const canvas = document.createElement('canvas').getContext('2d')!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v);
    };
    const over = (top: number[], bottom: number[]) => top.slice(0, 3).map((v, i) => v * top[3] + bottom[i] * (1 - top[3]));
    const luminance = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return elements.filter((el) => (el as HTMLElement).checkVisibility()).map((el) => {
      const layers = [];
      for (let parent: Element | null = el; parent; parent = parent.parentElement) layers.push(rgba(getComputedStyle(parent).backgroundColor));
      let bg = [255, 255, 255];
      for (const layer of layers.reverse()) bg = over(layer, bg);
      const fg = over(rgba(getComputedStyle(el).color), bg);
      const a = luminance(fg), b = luminance(bg);
      return { text: el.textContent, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
  });
}

test.beforeEach(async ({ app: page }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await boot(page);
  await seed(page, { 'Display/Example.md': NOTE, 'Elsewhere.md': '# Elsewhere\nInvented text.\n', ...Object.fromEntries(['table', 'board', 'cards', 'list'].map((type) => [`Dates-${type}.base`, base(type)])) });
  await page.evaluate(() => {
    const s = window.__tessera!.settings;
    s.set('editor', 'properties', 'collapsed');
    s.set('editor', 'dateFormat', 'D MMM YYYY');
    s.set('editor', 'dateTimeFormat', 'D MMM YYYY HH:mm');
  });
});

test('collapse is compact, remembered across modes and reloads, with caret entry and Escape', async ({ app: page }) => {
  await open(page);
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(page)).toContainText('6 properties');
  expect((await block(page).boundingBox())!.height).toBeLessThan(50);
  await expect(block(page).locator('.pp-summary-chip').first()).toHaveText('#studio');
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await toggle(page).click();
  await open(page, 'live', 'Elsewhere.md');
  await open(page, 'reading');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => window.__tessera!.settings.flush());
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await open(page, 'live');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => {
    const editor = window.__tessera!.workspace.activeEditor()!;
    const line = editor.getValue().split('\n').findIndex((s) => s === 'First body line.');
    editor.setCursor({ line, ch: 0 }); editor.focus();
  });
  await page.keyboard.press('ArrowUp');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  expect(await block(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content').first()).toBeFocused();
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-properties'));
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  expect(await read(page)).toBe(NOTE);
});

for (const mode of ['live', 'reading']) test(`anchors scroll while toggling properties above the viewport in ${mode}`, async ({ app: page }) => {
  await open(page, mode);
  await expect(toggle(page)).toBeVisible();
  const scroller = page.locator(mode === 'live' ? '.cm-scroller' : '.md-reading-scroll').first();
  await scroller.evaluate((el) => { el.scrollTop = 500; });
  await page.waitForTimeout(250);
  const marker = () => page.evaluate((m) => {
    const host = document.querySelector(m === 'live' ? '.cm-scroller' : '.md-reading-scroll')!;
    const top = host.getBoundingClientRect().top;
    return [...host.querySelectorAll(m === 'live' ? '.cm-line' : 'p')].map((el) => ({ text: el.textContent, y: el.getBoundingClientRect().top })).find((p) => p.y >= top + 20)!;
  }, mode);
  const before = await marker();
  for (const expected of ['true', 'false']) {
    await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-properties'));
    await expect(toggle(page)).toHaveAttribute('aria-expanded', expected);
    await page.waitForTimeout(350);
    const after = await marker();
    expect(after.text).toBe(before.text);
    expect(Math.abs(after.y - before.y)).toBeLessThan(3);
  }
});

test('edits dates by keyboard and mouse while preserving every other YAML byte', async ({ app: page }) => {
  await open(page);
  await toggle(page).click();
  const due = block(page).locator('.pp-row', { has: page.getByRole('button', { name: 'Property type for due', exact: true }) }).getByRole('button', { name: 'Edit date', exact: true });
  await expect(due).toHaveText('4 Dec 2026');
  await due.focus();
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Choose a date' });
  await expect(picker.getByRole('textbox', { name: 'Date', exact: true })).toBeFocused();
  await picker.getByRole('textbox', { name: 'Date', exact: true }).fill('30 Feb 2026');
  await page.keyboard.press('Enter');
  await expect(picker.getByRole('alert')).toBeVisible();
  expect(await read(page)).toBe(NOTE);
  await picker.getByRole('textbox', { name: 'Date', exact: true }).fill('5 Dec 2026');
  await page.keyboard.press('Enter');
  await expect.poll(() => read(page)).toBe(NOTE.replace('due: 2026-12-04', 'due: 2026-12-05'));
  await due.click();
  await picker.getByRole('gridcell', { name: '2026-12-06', exact: true }).click();
  await expect.poll(() => read(page)).toBe(NOTE.replace('due: 2026-12-04', 'due: 2026-12-06'));
  await due.click();
  await picker.getByRole('textbox', { name: 'Date', exact: true }).press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect.poll(() => read(page)).toBe(NOTE.replace('due: 2026-12-04', 'due: 2026-12-07'));
});

test('reading notes keep separate states and reduced motion disables the height transition', async ({ app: page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seed(page, { 'Display/Second.md': NOTE.replace('status: draft', 'status: review') });
  await open(page, 'reading');
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  expect(await block(page).locator('.pp-body').evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  await open(page, 'reading', 'Display/Second.md');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await open(page, 'reading');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'properties', 'hidden'));
  await expect(block(page)).toHaveCount(0);
  expect(await read(page)).toBe(NOTE);
});

test('a note toggles on the first click after another note was toggled, by mouse, keyboard and command', async ({ app: page }) => {
  const second = NOTE.replace('status: draft', 'status: review');
  await seed(page, { 'Display/Second.md': second, 'Display/Third.md': NOTE.replace('status: draft', 'status: final') });
  await open(page);
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  for (const mode of ['live', 'reading']) {
    await open(page, mode, 'Display/Second.md');
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(block(page)).not.toHaveClass(/pp-collapsed/);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  }
  await open(page, 'live', 'Display/Third.md');
  await toggle(page).focus();
  await page.keyboard.press('Enter');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await open(page, 'reading', 'Display/Third.md');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-properties'));
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => window.__tessera!.vault.read('Display/Second.md'))).toBe(second);
});

test('date settings change documents, both property panes and all database layouts', async ({ app: page }) => {
  await open(page);
  await page.evaluate(() => window.__tessera!.ui.openSettings('editor'));
  await page.getByRole('combobox', { name: 'Date format', exact: true }).selectOption('DD/MM/YYYY');
  await page.getByRole('combobox', { name: 'Date and time format', exact: true }).selectOption('MM/DD/YYYY HH:mm');
  await page.locator('.settings-close').click();
  await expect(block(page)).toContainText('04/12/2026');
  await toggle(page).click();
  await expect(block(page).getByRole('button', { name: 'Edit date and time' })).toHaveText('12/04/2026 14:30');
  await reveal(page, 'file-properties');
  await expect(page.locator('.pr-list').getByRole('button', { name: 'due', exact: true })).toHaveText('04/12/2026');
  await reveal(page, 'all-properties');
  await expect(page.getByLabel('due in active note')).toHaveText('04/12/2026');
  await open(page, 'reading');
  await expect(block(page).getByRole('button', { name: 'Edit date', exact: true }).first()).toHaveText('04/12/2026');
  for (const type of ['table', 'board', 'cards', 'list']) {
    await open(page, 'live', `Dates-${type}.base`);
    await expect(page.locator('.db-date').first()).toContainText('04/12/2026');
  }
  await open(page, 'live', 'Dates-table.base');
  await page.locator('.db-td[data-col="due"]').dblclick();
  const input = page.getByRole('dialog', { name: 'Choose a date' }).getByRole('textbox', { name: 'Date', exact: true });
  await input.fill('08/12/2026');
  await input.press('Enter');
  await expect.poll(() => read(page)).toBe(NOTE.replace('due: 2026-12-04', 'due: 2026-12-08'));
});

for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic']) for (const scheme of ['light', 'dark']) {
  test(`compact properties and picker in ${skin || 'default'} ${scheme}`, async ({ app: page }) => {
    await page.evaluate(({ skin, scheme }) => {
      window.__tessera!.settings.set('appearance', 'themeName', skin);
      window.__tessera!.settings.set('appearance', 'theme', scheme as 'light' | 'dark');
    }, { skin, scheme });
    await page.waitForFunction((key) => ((document.getElementById('tessera-theme')?.textContent ?? '').length > 100) === !!key, skin);
    await page.setViewportSize({ width: 800, height: 700 });
    await open(page);
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    const width = await block(page).evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    expect(width.scroll).toBeLessThanOrEqual(width.width + 1);
    expect((await contrast(page, '.pp-summary-chip:not(.is-hidden), .pp-header')).filter((result) => result.ratio < 4.5)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`collapsed-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
    await toggle(page).click();
    await block(page).getByRole('button', { name: 'Edit date', exact: true }).first().click();
    await expect(page.getByRole('dialog', { name: 'Choose a date' })).toBeVisible();
    expect((await contrast(page, '.pp-datepicker .pp-cal-day, .pp-datepicker .pp-cal-month, .pp-datepicker .pp-cal-foot button')).filter((result) => result.ratio < 4.5)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`properties-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
  });
}

test('Editorial keeps margin properties expanded and restores the inline state after resizing', async ({ app: page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'themeName', 'builtin:editorial'));
  for (const mode of ['live', 'reading']) {
    await open(page, mode);
    await expect(block(page)).toHaveClass(/pp-margin/);
    await expect(toggle(page)).toBeDisabled();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(block(page)).not.toHaveClass(/pp-margin/);
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    await page.setViewportSize({ width: 1900, height: 1000 });
  }
});

test('custom patterns validate live, relative labels update at midnight and time edits stay ISO', async ({ app: page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 4, 23, 59, 59));
  await open(page);
  await page.evaluate(() => window.__tessera!.ui.openSettings('editor'));
  await page.getByRole('combobox', { name: 'Date format', exact: true }).selectOption('custom');
  const custom = page.getByRole('textbox', { name: 'Custom date format', exact: true });
  await custom.fill('YYYY-MM');
  await expect(custom).toHaveAttribute('aria-invalid', 'true');
  expect(await page.evaluate(() => window.__tessera!.settings.store.editor.dateFormat)).toBe('D MMM YYYY');
  await custom.fill('MMMM D, YYYY');
  await expect(page.locator('.settings-content-body')).toContainText('Example: December 4, 2026');
  await page.screenshot({ path: test.info().outputPath('date-format-settings.png') });
  await page.getByRole('switch', { name: 'Show relative dates' }).click();
  await page.locator('.settings-close').click();
  await toggle(page).click();
  const due = block(page).getByRole('button', { name: 'Edit date', exact: true }).first();
  await expect(due).toHaveText('today');
  await expect(due).toHaveAttribute('title', 'December 4, 2026');
  await page.clock.setFixedTime(new Date(2026, 11, 5));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(due).toHaveText('yesterday');
  const meeting = block(page).getByRole('button', { name: 'Edit date and time' });
  await meeting.click();
  const picker = page.getByRole('dialog', { name: 'Choose a date' });
  await picker.getByLabel('Time', { exact: true }).fill('16:45');
  await picker.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => read(page)).toBe(NOTE.replace('meeting: 2026-12-04T14:30', 'meeting: 2026-12-04T16:45'));
  await meeting.click();
  await picker.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(() => read(page)).toBe(NOTE.replace('meeting: 2026-12-04T14:30', 'meeting: null'));
});
