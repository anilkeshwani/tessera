import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, pickTheme, settle } from './skin_acceptance_support';

const path = 'Adaptive table survey.md';
const prose = 'An invented survey records the water level with `sample_code` and a [field guide](https://example.invalid/guide) for comparison.';
const table = (rows = 7) => '| Survey label | Observation |\n| --- | --- |\n' + Array.from({ length: rows }, (_, i) => `| Station number ${i} | ${prose} |`).join('\n');
const source = 'Body text with `sample_code` for comparison.\n\n' + table() + '\n\nAfter the survey.\n';
const cell = (page: Page, row = 0, col = 0) => page.locator(`.lp-table-widget:visible .lp-cell[data-row="${row}"][data-col="${col}"]`).first();
async function start(page: Page, text = source) {
  await boot(page, 'light');
  await page.evaluate(async ({ path, text }) => {
    const app = window.__tessera!;
    await app.vault.create(path, text); await app.workspace.openFile(path);
    app.workspace.toggleSidebar('left', false); app.workspace.toggleSidebar('right', false);
  }, { path, text });
  await expect(cell(page)).toBeVisible();
}
const widths = (page: Page) => page.locator('.lp-table-widget:visible .lp-table col').evaluateAll(cols => cols.map(col => col.getBoundingClientRect().width));

test('adapts to labels, prose and pane width without moving columns during cell edits', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'the two columns\' minimum widths already fill the 348 px phone pane, so there is no spare width to adapt');
  await start(page);
  const scroll = page.locator('.lp-table-scroll');
  await expect.poll(async () => {
    const [label, paragraph] = await widths(page);
    return paragraph / label;
  }).toBeGreaterThan(2);
  const size = await scroll.evaluate(el => ({ width: el.clientWidth, table: el.querySelector('table')!.getBoundingClientRect().width, height: el.clientHeight, contentHeight: el.scrollHeight }));
  expect(Math.abs(size.width - size.table)).toBeLessThan(2);
  expect(size.contentHeight - size.height).toBeLessThan(2);
  expect(size.height).toBeGreaterThan(440);
  expect(await cell(page).evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); return range.getClientRects().length; })).toBe(1);
  const before = await widths(page);
  await cell(page).click(); await page.keyboard.press('End');
  await page.keyboard.insertText(' with a much longer observation that needs more room');
  expect(await widths(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await widths(page))[0]).toBeGreaterThan(before[0]);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setValue('| A | B |\n| --- | --- |\n| short | tiny |'));
  await expect.poll(() => page.locator('.lp-table').evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(300);
  await page.evaluate(text => window.__tessera!.workspace.activeEditor()!.setValue(text), '| First | Second |\n| --- | --- |\n| ' + prose + ' | ' + prose + ' |');
  await expect.poll(async () => Math.abs((await widths(page))[0] - (await widths(page))[1])).toBeLessThan(2);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(() => scroll.evaluate(el => Math.abs(el.clientWidth - el.querySelector('table')!.getBoundingClientRect().width))).toBeLessThan(2);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setValue('| A | B |\n| --- | --- |\n| ' + 'x'.repeat(500) + ' | ' + 'y'.repeat(500) + ' |'));
  await expect.poll(() => scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
});

test('resizes from a body-row boundary with the mouse and preserves only the chosen width', async ({ app: page }) => {
  await start(page);
  const edge = page.getByRole('separator', { name: 'Resize column 1', exact: true });
  const before = await widths(page), box = (await edge.boundingBox())!, row = (await cell(page, 2).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(8);
  expect(box.y + box.height).toBeGreaterThan(row.y + row.height);
  await page.mouse.move(box.x + box.width / 2, row.y + row.height / 2);
  await expect(edge).toHaveCSS('cursor', 'col-resize');
  expect(await edge.evaluate(el => getComputedStyle(el, '::after').opacity)).toBe('1');
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 80, row.y + row.height / 2, { steps: 12 }); await page.mouse.up();
  const after = await widths(page);
  expect(after[0] - before[0]).toBeCloseTo(80, 0);
  expect(after[1]).toBeLessThan(before[1]);
  const saved = await page.evaluate(path => window.__tessera!.settings.data<Record<string, { widths: number[] }[]>>('tableViews', {})[path][0].widths, path);
  expect(saved[0]).toBeCloseTo(after[0], 0); expect(saved[1] ?? 0).toBe(0);
  await page.evaluate(async path => { await window.__tessera!.workspace.openFile(path, { state: { mode: 'reading' } }); }, path);
  await expect.poll(async () => (await widths(page))[0]).toBeCloseTo(after[0], 0);
  await edge.dblclick(); await expect.poll(async () => (await widths(page))[0]).toBeCloseTo(before[0], 0);
  await edge.focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await widths(page))[0]).toBeGreaterThan(before[0]);
  await page.keyboard.press('Home'); await expect.poll(async () => (await widths(page))[0]).toBeCloseTo(before[0], 0);
});

test('matches body typography and keeps chrome out of document flow in every skin and mode', async ({ app: page }, info) => {
  test.setTimeout(240_000); await start(page);
  await page.evaluate(() => window.__tessera!.vault.create('Table layout blank.md', 'An invented blank page.'));
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(s => window.__tessera!.settings.set('appearance', 'theme', s), scheme); await settle(page);
      for (const mode of ['live', 'visual', 'reading'] as const) {
        await page.evaluate(() => window.__tessera!.workspace.openFile('Table layout blank.md'));
        await expect(page.locator('.lp-table-widget')).toHaveCount(0);
        const firstFrames = await page.evaluate(async ({ path, mode }) => {
          await window.__tessera!.workspace.openFile(path, { state: { mode, scroll: 0 } });
          const sizes: number[][] = [], deadline = performance.now() + 5000;
          while (sizes.length < 8 && performance.now() < deadline) {
            await new Promise(requestAnimationFrame);
            const root = [...document.querySelectorAll<HTMLElement>('.lp-table-widget')].find(el => el.offsetParent);
            if (root) { const box = root.getBoundingClientRect(); sizes.push([box.width, box.height]); }
          }
          return sizes;
        }, { path, mode });
        expect(firstFrames, `${skin || 'default'} ${scheme} ${mode}: first paint`).toHaveLength(8);
        expect(firstFrames, `${skin || 'default'} ${scheme} ${mode}: stable size`).toEqual(Array(8).fill(firstFrames[0]));
        await expect(cell(page)).toBeVisible();
        await page.mouse.move(0, 0);
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        const toolbar = page.locator('.lp-table-widget:visible .lp-table-toolbar').first();
        await expect(toolbar).toHaveCSS('opacity', '0');
        const geometry = await page.locator('.lp-table-widget:visible').first().boundingBox();
        await cell(page).focus();
        await expect(toolbar).toHaveCSS('opacity', '1');
        expect(await page.locator('.lp-table-widget:visible').first().boundingBox()).toEqual(geometry);
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        await cell(page).hover();
        expect(await page.locator('.lp-table-widget:visible').first().boundingBox()).toEqual(geometry);
        const frames = await page.locator('.lp-table-widget:visible').first().evaluate(async root => {
          const sizes: number[][] = [];
          for (let i = 0; i < 8; i++) {
            await new Promise(requestAnimationFrame);
            const box = root.getBoundingClientRect();
            sizes.push([box.width, box.height]);
          }
          return sizes;
        });
        expect(frames).toEqual(Array(8).fill([geometry!.width, geometry!.height]));
        const fonts = await page.locator('.lp-table-widget:visible').first().evaluate(root => {
          const body = root.closest('.md-reading')?.querySelector('p') ?? root.closest('.cm-content')!.querySelector('.cm-line')!;
          const font = (el: Element) => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.lineHeight]; };
          const code = body.querySelector('code, .lp-code, .cmt-code')!;
          return { body: font(body), header: font(root.querySelector('th .lp-cell')!), cell: font(root.querySelector('td .lp-cell')!), code: font(code), cellCode: font(root.querySelector('td code')!) };
        });
        expect(fonts.header).toEqual(fonts.body); expect(fonts.cell).toEqual(fonts.body);
        expect(fonts.cellCode.slice(0, 2)).toEqual(fonts.code.slice(0, 2));
        await expect(cell(page)).toHaveCSS('text-align', 'start');
        await page.screenshot({ path: info.outputPath(`adaptive-${skin.replace(':', '-') || 'default'}-${scheme}-${mode}.png`), animations: 'disabled' });
        if (mode !== 'reading') {
          await cell(page).click();
          const font = await cell(page).locator('.cm-content').evaluate(el => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.lineHeight]; });
          expect(font).toEqual(fonts.body);
          await expect(cell(page).locator('.cm-content')).toHaveCSS('margin-left', '0px');
          await expect(cell(page).locator('.cm-content')).toHaveCSS('margin-right', '0px');
          await page.keyboard.press('Escape');
        }
      }
    }
  }
});

test('keeps a large sticky header intact and navigates text boundaries', async ({ app: page }) => {
  await start(page, table(2000));
  expect(await page.locator('.lp-cell').count()).toBeLessThan(100);
  const scroll = page.locator('.lp-table-scroll');
  await scroll.evaluate(el => el.scrollTop = 700);
  await expect.poll(() => page.locator('thead th').evaluateAll(cells => Math.abs(cells[0].getBoundingClientRect().top - cells[1].getBoundingClientRect().top))).toBeLessThan(1);
  await expect(page.locator('thead')).toBeInViewport();
  expect(Math.abs((await page.locator('thead').boundingBox())!.y - (await scroll.boundingBox())!.y)).toBeLessThan(2);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.setValue('| A | B |\n| --- | --- |\n| alpha | beta |\n| gamma | delta |'));
  await cell(page).click(); await page.keyboard.press('Home'); await page.keyboard.press('ArrowRight');
  await expect(cell(page).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('End'); await page.keyboard.press('ArrowRight');
  await expect(cell(page, 0, 1).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Home'); await page.keyboard.press('ArrowLeft');
  await expect(cell(page).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(cell(page, 1, 0).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Tab'); await expect(cell(page, 1, 1).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(cell(page, 1, 0).locator('.cm-content')).toBeFocused();
});

test('exports every row with adaptive widths and prints at body size', async ({ app: page }) => {
  await start(page, source + '\n\n| First | Second |\n| --- | --- |\n| ' + prose + ' | ' + prose + ' |');
  const download = page.waitForEvent('download');
  await page.evaluate(() => window.__tessera!.commands.execute('export:note-html'));
  const file = await download;
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const html = Buffer.concat(chunks).toString('utf8');
  expect(html).toContain('md-table-static');
  const exported = await page.context().newPage();
  try {
    await exported.setContent(html);
    for (const media of ['screen', 'print'] as const) {
      await exported.emulateMedia({ media });
      const result = await exported.evaluate(() => {
        const tables = [...document.querySelectorAll('table')], body = getComputedStyle(document.querySelector('p')!);
        return { count: tables.length, rows: tables[0].querySelectorAll('tbody tr').length, sizes: tables.map(table => {
          const cells = [...table.querySelectorAll('th,td')];
          return { width: table.getBoundingClientRect().width, available: table.parentElement!.clientWidth, fonts: cells.map(cell => { const s = getComputedStyle(cell); return [s.fontFamily, s.fontSize, s.lineHeight]; }) };
        }), font: [body.fontFamily, body.fontSize, body.lineHeight] };
      });
      expect(result.count).toBe(2); expect(result.rows).toBe(7);
      for (const table of result.sizes) {
        expect(table.width).toBeLessThanOrEqual(table.available + 1);
        for (const font of table.fonts) expect(font).toEqual(result.font);
      }
    }
  } finally { await exported.close(); }
  await page.evaluate(() => { window.print = () => {}; window.__tessera!.commands.execute('editor:export-pdf'); });
  await expect(page.locator('.md-print .md-table-static')).toHaveCount(2);
  const fonts = await page.locator('.md-print').evaluate(root => {
    const font = (el: Element) => { const style = getComputedStyle(el); return [style.fontFamily, style.fontSize, style.lineHeight]; };
    return { body: font(root.querySelector('p')!), cells: [...root.querySelectorAll('th,td')].map(font) };
  });
  for (const font of fonts.cells) expect(font).toEqual(fonts.body);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
});

test('keeps the pinned column edge reachable after horizontal scrolling', async ({ app: page }) => {
  const header = Array.from({ length: 14 }, (_, c) => `Station ${c}`).join(' | ');
  await start(page, `| ${header} |\n| ${Array(14).fill('---').join(' | ')} |\n` + Array.from({ length: 3 }, () => '| ' + Array(14).fill('Sample label').join(' | ') + ' |').join('\n'));
  await cell(page).focus();
  await page.evaluate(() => window.__tessera!.commands.execute('editor:table-sticky'));
  const scroll = page.locator('.lp-table-scroll');
  await scroll.evaluate(el => el.scrollLeft = 350);
  const edge = page.getByRole('separator', { name: 'Resize column 1', exact: true });
  await expect.poll(async () => {
    const a = (await edge.boundingBox())!, b = (await cell(page, 1).boundingBox())!;
    return Math.abs(a.x + a.width / 2 - b.x - b.width);
  }).toBeLessThan(2);
  const before = (await widths(page))[0], box = (await edge.boundingBox())!, row = (await cell(page, 1).boundingBox())!;
  const x = box.x + box.width / 2, y = row.y + row.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y, { steps: 10 }); await page.mouse.up();
  await expect.poll(async () => (await widths(page))[0]).toBeCloseTo(before + 60, 0);
});
