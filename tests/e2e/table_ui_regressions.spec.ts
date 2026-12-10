import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, pickTheme, settle } from './skin_acceptance_support';
import { artifactName } from './artifact_name';

const NOTE = 'Invented table survey.md';
const skins = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const;
const source = (columns: number, rows = 3) => '---\nstatus: invented\n---\n\nBefore the survey.\n\n'
  + '| ' + Array.from({ length: columns }, (_, i) => `Station ${i + 1}`).join(' | ') + ' |\n'
  + '| ' + Array(columns).fill('---').join(' | ') + ' |\n'
  + Array.from({ length: rows }, (_, row) => '| ' + Array.from({ length: columns }, (_, col) => `Sample ${row + 1}.${col + 1}`).join(' | ') + ' |').join('\n')
  + '\n\n```text\nInvented survey readings\n```\n\nAfter the survey.\n';
const cell = (page: Page, row = 0, col = 0) => page.locator(`.lp-table-widget:visible .lp-cell[data-row="${row}"][data-col="${col}"]`);
async function start(page: Page, text = source(14)) {
  await boot(page, 'light');
  await page.evaluate(async ({ path, text }) => {
    const app = window.__tessera!;
    await app.vault.create(path, text); await app.workspace.openFile(path);
    app.workspace.toggleSidebar('left', false); app.workspace.toggleSidebar('right', false);
  }, { path: NOTE, text });
}
const fades = (page: Page) => page.locator('.lp-table-widget:visible .lp-table-fades').evaluate(el => ['::before', '::after'].map(pseudo => Number(getComputedStyle(el, pseudo).opacity)));

test('wide tables align with the text column and cue horizontal overflow in every skin', async ({ app: page }, info) => {
  test.setTimeout(180_000);
  await start(page);
  for (const skin of skins) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(s => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await settle(page);
      for (const mode of ['live', 'reading'] as const) {
        await page.evaluate(async ({ path, mode }) => { await window.__tessera!.workspace.openFile(path, { state: { mode } }); }, { path: NOTE, mode });
        const scroll = page.locator('.lp-table-widget:visible .lp-table-scroll');
        await expect(scroll).toBeVisible();
        await scroll.evaluate(el => el.scrollLeft = 0);
        await expect.poll(() => fades(page)).toEqual([0, 1]);
        const bounds = await scroll.evaluate(el => {
          const reference = el.closest('.md-reading')?.querySelector('.md-code-block') ?? el.closest('.cm-content')!.querySelector('.cm-line.lp-code-line')!;
          const box = el.getBoundingClientRect(), column = reference.getBoundingClientRect();
          return { left: box.left - column.left, right: box.right - column.right, overflow: el.scrollWidth - el.clientWidth };
        });
        expect(Math.abs(bounds.left)).toBeLessThanOrEqual(2);
        expect(Math.abs(bounds.right)).toBeLessThanOrEqual(2);
        expect(bounds.overflow).toBeGreaterThan(500);
        await cell(page).focus();
        for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        await expect.poll(() => fades(page)).toEqual([1, 1]);
        await page.screenshot({ animations: 'disabled', path: info.outputPath(artifactName(`overflow-${skin || 'default'}-${scheme}-${mode}.png`)) });
        await scroll.evaluate(el => el.scrollLeft = el.scrollWidth);
        await expect.poll(() => fades(page)).toEqual([1, 0]);
        await scroll.evaluate(el => el.scrollLeft = 0);
        await scroll.hover();
        await page.mouse.wheel(200, 0);
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        await scroll.evaluate(el => el.scrollLeft = 0);
        await page.keyboard.down('Shift'); await page.mouse.wheel(0, 200); await page.keyboard.up('Shift');
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        await scroll.evaluate(el => el.scrollLeft = 0);
        await page.mouse.move(0, 0); await page.keyboard.down('Shift'); await scroll.hover();
        await page.mouse.wheel(0, 200); await page.keyboard.up('Shift');
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await scroll.evaluate(el => el.scrollLeft = 0);
        await expect.poll(() => fades(page)).toEqual([0, 1]);
        await page.emulateMedia({ media: 'print' });
        await expect(page.locator('.lp-table-widget:visible .lp-table-fades')).toHaveCSS('display', 'none');
        await page.emulateMedia({ media: 'screen', reducedMotion: 'no-preference' });
      }
    }
  }
  await page.evaluate(async ({ path, text }) => {
    await window.__tessera!.workspace.openFile(path, { state: { mode: 'live' } });
    window.__tessera!.workspace.activeEditor()!.setValue(text);
  }, { path: NOTE, text: source(14, 100) });
  const tall = page.locator('.lp-table-widget:visible .lp-table-scroll');
  await expect(tall).toBeVisible();
  await tall.evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
  await page.mouse.move(0, 0); await tall.hover();
  await page.keyboard.down('Shift'); await page.mouse.wheel(0, 200); await page.keyboard.up('Shift');
  await expect.poll(() => tall.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  expect(await tall.evaluate(el => el.scrollTop)).toBe(0);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setValue('| A |\n| --- |\n| B |'));
  await expect.poll(() => fades(page)).toEqual([0, 0]);
});

test('table menus group actions, filter axes and keep keyboard submenus inside the viewport', async ({ app: page, isMobile }, info) => {
  test.setTimeout(180_000);
  if (!isMobile) await page.setViewportSize({ width: 900, height: 600 });
  await start(page, source(9));
  const panel = () => page.locator(isMobile ? '.sheet' : '.menu').first();
  const item = (name: string) => page.getByRole(isMobile ? 'button' : 'menuitem', { name, exact: true });
  const close = async () => { await page.keyboard.press('Escape'); await expect(panel()).toHaveCount(0); };
  const fits = async () => {
    await expect.poll(async () => {
      const box = (await panel().boundingBox())!;
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1;
    }).toBe(true);
  };
  for (const skin of skins) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(s => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await settle(page);
      const handle = page.getByRole('button', { name: 'Column 1 actions', exact: true });
      await page.mouse.move(0, 0);
      await handle.focus(); await page.keyboard.press('Enter');
      await expect(item('Duplicate column')).toBeVisible();
      expect(await panel().innerText()).not.toMatch(/row (above|below|up|down)|(?:Delete|Select|Duplicate) row/);
      expect(await panel().locator(isMobile ? '.sheet-sep' : '[role="separator"]').count()).toBeGreaterThan(2);
      await fits();
      if (isMobile) await item('Alignment').click();
      else {
        for (let i = 0; i < 20; i++) {
          await page.keyboard.press('ArrowDown');
          if (await page.locator('.menu-item.is-focused').textContent() === 'Alignment') break;
        }
        await page.keyboard.press('ArrowRight');
        await expect(page.getByRole('menu')).toHaveCount(2);
        await expect(page.locator('.menu').last().locator('.is-focused')).toHaveText('Align left');
      }
      await expect(item('Align center')).toBeVisible();
      await page.screenshot({ animations: 'disabled', path: info.outputPath(artifactName(`menu-${skin || 'default'}-${scheme}.png`)) });
      await item('Align center').click();
      await expect(panel()).toHaveCount(0);
      await expect(cell(page, -1)).toHaveCSS('text-align', 'center');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Row 1 actions', exact: true }).click();
      await expect(item('Duplicate row')).toBeVisible();
      expect(await panel().innerText()).not.toMatch(/(?:Insert|Delete|Select|Duplicate|Move) column|Alignment|Sort|Widths/);
      await fits(); await close();
      await page.mouse.move(0, 0);
      await cell(page).focus(); await page.keyboard.press('Shift+F10');
      await expect(item('Insert row above')).toBeVisible();
      await expect(item('Insert column left')).toBeVisible();
      await fits();
      if (!isMobile) {
        for (let i = 0; i < 30; i++) {
          await page.keyboard.press('ArrowDown');
          if (await page.locator('.menu-item.is-focused').textContent() === 'Edit as Markdown') break;
        }
        const selected = page.locator('.menu-item.is-focused');
        await expect(selected).toBeInViewport();
        expect(await panel().evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      }
      await close();
      await cell(page, -1).focus(); await page.keyboard.press('Shift+F10');
      await expect(item('Delete row')).toHaveCount(0);
      await expect(item('Insert row below')).toBeVisible(); await close();
    }
  }
});

test('keeps the palette focused when an opened note finishes loading', async ({ app: page }) => {
  await boot(page, 'light');
  let releasePalette!: () => void;
  const paletteReady = new Promise<void>(resolve => releasePalette = resolve);
  await page.route(/\/assets\/openPalette-.*\.js$/, async route => { await paletteReady; await route.fallback(); });
  try {
    await page.evaluate(async path => {
      const app = window.__tessera!, text = 'An invented note waiting for its editor.\n';
      await app.vault.create(path, text);
      const read = app.vault.read.bind(app.vault);
      app.vault.read = file => file === path ? new Promise<string>(resolve => {
        Object.assign(window, { releaseTableNote: () => { app.vault.read = read; resolve(text); } });
      }) : read(file);
      await app.workspace.openFile(path);
    }, NOTE);
    await page.keyboard.press('ControlOrMeta+p');
    await expect(page.locator('.suggest-input')).toBeFocused();
    await page.evaluate(() => (window as unknown as { releaseTableNote(): void }).releaseTableNote());
    await expect(page.locator('.cm-content')).toBeVisible();
    await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
    await expect(page.locator('.suggest-input')).toBeFocused();
    releasePalette();
    await expect(page.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: 'Commands', exact: true }).click();
    await page.locator('.suggest-input').fill('table');
    await expect(page.locator('.suggest-item').filter({ hasText: 'Insert table' })).toBeVisible();
  } finally { releasePalette(); }
});

test('typing table in the palette finds insertion in every editing mode and actions for a table', async ({ app: page }, info) => {
  test.setTimeout(120_000);
  await start(page, 'An invented note without a table.\n');
  await page.keyboard.press('ControlOrMeta+p');
  await expect(page.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Commands', exact: true }).click();
  await page.locator('.suggest-input').fill('table');
  await expect(page.locator('.suggest-item').filter({ hasText: 'Insert table' })).toBeVisible();
  await page.keyboard.press('Escape');
  for (const skin of ['', 'builtin:instrument'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(s => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      for (const mode of ['live', 'source', 'visual'] as const) {
        await page.evaluate(async ({ path, mode }) => { await window.__tessera!.workspace.openFile(path, { state: { mode } }); window.__tessera!.workspace.activeEditor()!.focus(); }, { path: NOTE, mode });
        await page.keyboard.press('ControlOrMeta+Shift+p');
        await page.locator('.suggest-input').fill('table');
        await expect(page.locator('.suggest-item').filter({ hasText: 'Insert table' })).toBeVisible();
        await page.screenshot({ animations: 'disabled', path: info.outputPath(artifactName(`palette-${skin || 'default'}-${scheme}-${mode}.png`)) });
        await page.keyboard.press('Escape');
      }
    }
  }
  await page.evaluate(async ({ path, text }) => {
    await window.__tessera!.workspace.openFile(path, { state: { mode: 'live' } });
    window.__tessera!.workspace.activeEditor()!.setValue(text);
  }, { path: NOTE, text: source(9) });
  await cell(page).click();
  await page.keyboard.press('ControlOrMeta+Shift+p'); await page.locator('.suggest-input').fill('table');
  await expect(page.locator('.suggest-item').filter({ hasText: 'Table:' }).first()).toBeVisible();
  await page.locator('.suggest-input').fill('Table: insert row below');
  await expect(page.locator('.suggest-item').first()).toContainText('Table: insert row below');
  await page.keyboard.press('Enter');
  await expect(page.locator('.lp-table')).toHaveAttribute('aria-rowcount', '5');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Shift+p'); await page.locator('.suggest-input').fill('Insert table');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Insert table' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.settings.set('keymapPreset', 'obsidian'));
  await page.keyboard.press('ControlOrMeta+p'); await page.locator('.suggest-input').fill('table');
  await expect(page.getByRole('tab', { name: 'Commands', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.suggest-item').filter({ hasText: 'Insert table' })).toBeVisible();
});
