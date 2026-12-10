import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, pickTheme } from './skin_acceptance_support';

const NOTE = 'Table laboratory.md';
const SOURCE = '# Table laboratory\n\nBefore.\n\n| Name | Value |\n| :-- | --: |\n| Apple | 2 |\n| Pear | 10 |\n\nAfter.\n';
async function start(page: Page, text = SOURCE) {
  await boot(page, 'light');
  await page.evaluate(async ({ path, text }) => {
    const app = window.__tessera!; await app.vault.create(path, text); await app.vault.create('Orchard handbook.md', '# Orchard handbook\n'); await app.workspace.openFile(path);
  }, { path: NOTE, text });
  await expect(page.locator('.lp-table-widget').first()).toBeVisible();
}
const cell = (page: Page, row: number, col: number) => page.locator(`.lp-cell[data-row="${row}"][data-col="${col}"]`);
const value = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());
const command = (page: Page, name: string) => page.evaluate(id => window.__tessera!.commands.execute(`editor:table-${id}`), name);
async function replace(page: Page, row: number, col: number, text: string) {
  await cell(page, row, col).click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.insertText(text);
}
async function paste(page: Page, plain: string, html = '') {
  await page.evaluate(({ plain, html }) => {
    const data = new DataTransfer(); data.setData('text/plain', plain); if (html) data.setData('text/html', html);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { plain, html });
}

test('edits inline Markdown, completes wikilinks and escapes pipes', async ({ app: page }) => {
  await start(page);
  await replace(page, 0, 0, '**Fresh** `a|b` ==ripe== #fruit $x$ [^a]');
  await page.keyboard.press('Tab');
  await expect(cell(page, 0, 0).locator('strong')).toHaveText('Fresh');
  await expect(cell(page, 0, 0).locator('code')).toHaveText('a|b');
  expect(await value(page)).toContain('`a\\|b`');
  await page.keyboard.insertText('[[Orchard');
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  // Emulated Android applies Enter a frame late, so wait for the completion before Escape.
  await page.keyboard.press('Enter'); await expect.poll(() => value(page)).toContain('[[Orchard handbook]]');
  await page.keyboard.press('Escape');
  await replace(page, 1, 0, 'Bold command'); await page.keyboard.press('ControlOrMeta+a');
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-bold')); await page.keyboard.press('Tab');
  await expect(cell(page, 1, 0).locator('strong')).toHaveText('Bold command');
  await page.keyboard.insertText('[[Orchard'); await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter'); await expect(page.locator('.lp-cell .cm-content')).toHaveCount(0);
});

test('toggles several checkboxes', async ({ app: page }) => {
  await start(page, SOURCE.replace('Apple', '[ ] pick [x] wash'));
  await cell(page, 0, 0).getByRole('checkbox').first().check();
  expect(await value(page)).toContain('[x] pick [x] wash');
  await cell(page, 0, 0).getByRole('checkbox').nth(1).uncheck();
  expect(await value(page)).toContain('[x] pick [ ] wash');
});

test('inserts breaks and continues lists with Shift+Enter', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'Shift+Enter is a hardware-keyboard chord; under Android emulation the cell editor receives a plain Enter and moves to the next row (not verified on a real device)');
  await start(page, SOURCE.replace('Apple', '[ ] pick [x] wash'));
  await replace(page, 1, 0, 'Lunch'); await page.keyboard.press('Shift+Enter'); await page.keyboard.insertText('- first'); await page.keyboard.press('Enter'); await page.keyboard.insertText('second'); await page.keyboard.press('Tab');
  expect(await value(page)).toContain('Lunch<br>- first<br>- second');
  await expect(cell(page, 1, 0).locator('li')).toHaveText(['first', 'second']);
});

test('renders local images, math, tags and numbered footnotes', async ({ app: page }) => {
  await start(page, SOURCE + '\n[^a]: A synthetic footnote.\n');
  await page.evaluate(async () => {
    await window.__tessera!.vault.create('Table image.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'));
  });
  await replace(page, 0, 0, '![Fruit](Table%20image.svg) *fresh* ==ripe== #fruit $x$ [^a]'); await page.keyboard.press('Tab');
  await expect(cell(page, 0, 0).locator('img')).toBeVisible();
  await expect.poll(() => cell(page, 0, 0).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(cell(page, 0, 0).locator('.katex')).toBeVisible();
  await expect(cell(page, 0, 0).locator('em')).toHaveText('fresh'); await expect(cell(page, 0, 0).locator('mark')).toHaveText('ripe');
  await expect(cell(page, 0, 0).locator('.tag')).toHaveText('#fruit'); await expect(cell(page, 0, 0).locator('.lp-cell-footnote')).toHaveText('1');
});

test('navigates cells, adds rows and undoes structure actions', async ({ app: page }) => {
  await start(page); await cell(page, 0, 0).click(); await page.keyboard.press('Tab');
  await expect(cell(page, 0, 1).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(cell(page, 0, 0).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(cell(page, 1, 0).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowUp'); await expect(cell(page, 0, 0).locator('.cm-content')).toBeFocused();
  // Emulated Android holds an Enter for a frame and a second Enter replaces it, so wait for each move.
  await page.keyboard.press('Enter'); await expect(cell(page, 1, 0).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(cell(page, 2, 0).locator('.cm-content')).toBeFocused();
  await command(page, 'row-duplicate'); await expect(cell(page, 3, 0)).toBeAttached();
  await page.keyboard.press('ControlOrMeta+z'); await expect(cell(page, 3, 0)).toHaveCount(0);
  // Capital Z is what a keyboard sends with Shift; CodeMirror reads Control+Shift with a lowercase z as Control+z on Linux.
  await page.keyboard.press('ControlOrMeta+Shift+Z'); await expect(cell(page, 3, 0)).toBeAttached();
  await cell(page, -1, 0).click(); await page.keyboard.press('Shift+Tab'); await expect(page.locator('.lp-cell .cm-content')).toHaveCount(0);
  await cell(page, 3, 1).click(); await page.keyboard.press('Tab'); await expect(cell(page, 4, 0).locator('.cm-content')).toBeFocused();
});

test('uses handles, menus and Alt arrows for structure', async ({ app: page, isMobile }) => {
  await start(page);
  await page.getByRole('button', { name: 'Column 1 actions', exact: true }).click();
  // Menus are bottom sheets on phones.
  await (isMobile ? page.locator('.sheet-row').filter({ hasText: /^Duplicate column$/ }) : page.getByRole('menuitem', { name: 'Duplicate column', exact: true })).click();
  await expect(cell(page, 0, 2)).toBeAttached();
  await replace(page, 0, 1, 'Plum'); await page.keyboard.press('Alt+ArrowRight');
  expect(await value(page)).toMatch(/Apple\s*\|\s*2\s*\|\s*Plum/);
  await command(page, 'align-center'); expect(await value(page)).toContain(':-:');
});

test('drags rows, columns and cell ranges and crosses cell edges', async ({ app: page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Row 1 actions', exact: true }).dragTo(cell(page, 1, 0));
  expect(await cell(page, 0, 0).textContent()).toBe('Pear');
  await page.getByRole('button', { name: 'Column 1 actions', exact: true }).dragTo(cell(page, -1, 1));
  expect(await cell(page, -1, 0).textContent()).toBe('Value');
  await cell(page, 0, 0).click(); await page.keyboard.press('ControlOrMeta+ArrowRight'); await page.keyboard.press('ArrowRight');
  await expect(cell(page, 0, 1).locator('.cm-content')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Enter');
  const a = await cell(page, 0, 0).boundingBox(), b = await cell(page, 1, 1).boundingBox();
  await page.mouse.move(a!.x + a!.width / 2, a!.y + a!.height / 2); await page.mouse.down();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('.lp-cell[aria-selected="true"]')).toHaveCount(4);
});

test('selects and pastes ranges and copies Markdown', async ({ app: page }) => {
  await start(page); await cell(page, 0, 0).click(); await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.lp-cell[aria-selected="true"]')).toHaveCount(2);
  await paste(page, 'Berry\t3\nMelon\t4');
  expect(await value(page)).toContain('Berry'); expect(await value(page)).toContain('Melon');
  await command(page, 'row-select');
  const copied = await page.evaluate(() => {
    const data = new DataTransfer(); document.activeElement!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); return { text: data.getData('text/plain'), markdown: data.getData('text/markdown') };
  });
  expect(copied.text).toContain('\t'); expect(copied.markdown).toContain('|');
  await paste(page, '', '<table><tr><td>From HTML</td><td>9</td></tr></table>'); expect(await value(page)).toContain('From HTML');
});

test('resizes, persists after text above and resets widths', async ({ app: page }) => {
  const columnWidth = () => page.locator('.lp-table col').first().evaluate(el => parseFloat((el as HTMLElement).style.width));
  await start(page); const edge = page.getByRole('separator', { name: 'Resize column 1' }); const box = await edge.boundingBox();
  const adaptive = await columnWidth();
  // The handle is wider on phones, so the drag is measured from its center.
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 10); await page.mouse.down(); await page.mouse.move(box!.x + box!.width / 2 + 100, box!.y + 10); await page.mouse.up();
  const width = await columnWidth(); expect(width).toBeGreaterThan(adaptive + 80);
  await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.cm.dispatch({ changes: { from: 0, insert: 'Above.\n\n' } }));
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
  await expect(page.locator('.md-reading .lp-table')).toBeVisible();
  expect(await page.locator('.lp-table col').first().evaluate(el => parseFloat((el as HTMLElement).style.width))).toBe(width);
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading')); await command(page, 'reset-widths');
  await expect.poll(columnWidth).toBeCloseTo(adaptive, 0);
  await page.getByRole('separator', { name: 'Resize column 1' }).dblclick();
  await expect.poll(columnWidth).toBeCloseTo(adaptive, 0);
  await command(page, 'sticky'); await expect(page.locator('.cm-editor .lp-table-widget').first()).toHaveClass(/lp-table-sticky/);
});

test('edits a final table without adding a trailing newline', async ({ app: page }) => {
  await start(page, '| Name | Count |\n| --- | --- |\n| Pear | 2 |');
  await replace(page, 0, 0, 'Plum'); await page.keyboard.press('Escape');
  expect(await value(page)).toContain('Plum'); expect((await value(page)).endsWith('\n')).toBe(false);
});

test('toggles raw source and the render setting without rewriting untouched tables', async ({ app: page }) => {
  await start(page);
  await page.locator('.lp-table-widget').hover();
  await page.getByRole('button', { name: 'Edit as Markdown', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Render table', exact: true })).toBeVisible();
  expect(await value(page)).toBe(SOURCE);
  await page.getByRole('button', { name: 'Render table', exact: true }).click(); await expect(page.locator('.lp-table-widget')).toBeVisible();
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'renderTables', false)); await expect(page.locator('.lp-table-widget')).toHaveCount(0);
  await page.evaluate(() => window.__tessera!.settings.set('editor', 'renderTables', true)); await expect(page.locator('.lp-table-widget')).toBeVisible();
  expect(await value(page)).toBe(SOURCE);
});

test('pastes spreadsheet text into a note and opens the size picker', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => { const v = window.__tessera!.workspace.activeEditor()!.cm; v.dispatch({ selection: { anchor: v.state.doc.length } }); v.focus(); });
  await paste(page, 'Label,Amount\nPear,20\nApple,3'); await expect(page.locator('.lp-table-widget')).toHaveCount(2);
  await page.evaluate(() => window.__tessera!.commands.execute('editor:insert-table'));
  await expect(page.getByRole('dialog', { name: 'Insert table' })).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Columns' }).fill('4'); await page.getByRole('button', { name: 'Insert table', exact: true }).click();
  expect(await value(page)).toContain('Label');
});

test('targets commands at the table with keyboard focus', async ({ app: page }) => {
  await start(page, SOURCE + '\n| Item | Quantity |\n| --- | --- |\n| Peach | 3 |\n');
  await page.locator('.lp-table-widget').first().locator('.lp-cell[data-row="0"][data-col="0"]').click(); await page.keyboard.press('Escape');
  await page.locator('.lp-table-widget').nth(1).locator('.lp-cell[data-row="0"][data-col="0"]').focus(); await command(page, 'column-after');
  await expect(page.locator('.lp-table').first()).toHaveAttribute('aria-colcount', '2');
  await expect(page.locator('.lp-table').nth(1)).toHaveAttribute('aria-colcount', '3');
});

test('updates reading-view checkboxes and preserves CRLF on disk', async ({ app: page }) => {
  await start(page, SOURCE.replace('Apple', '[ ] gather [x] label').replace(/\n/g, '\r\n'));
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
  await expect(page.locator('.md-reading .lp-cell-task')).toHaveCount(2);
  await page.locator('.md-reading .lp-cell-task').first().check();
  await expect.poll(() => page.evaluate(p => window.__tessera!.vault.read(p), NOTE)).toContain('[x] gather');
  const text = await page.evaluate(p => window.__tessera!.vault.read(p), NOTE); expect(text.replace(/\r\n/g, '')).not.toContain('\n');
});

test('maps reading tasks through edits in another pane without restoring stale text', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'needs two panes side by side; the phone shows one leaf');
  const original = SOURCE.replace('Apple', '[ ] gather');
  await start(page, original);
  await page.evaluate(async p => {
    await window.__tessera!.workspace.openFile(p, { target: 'split-right' });
    window.__tessera!.commands.execute('editor:toggle-reading');
  }, NOTE);
  await expect(page.locator('.md-reading .lp-cell-task')).toHaveCount(1);
  const result = await page.evaluate(p => {
    const editor = window.__tessera!.workspace.leavesForFile(p).find(leaf => leaf.editor)!.editor!;
    const checkbox = document.querySelector<HTMLInputElement>('.md-reading .lp-cell-task')!;
    const at = editor.getValue().indexOf('Value');
    editor.cm.dispatch({ changes: [{ from: 0, insert: 'Inserted paragraph.\n\n' }, { from: at, to: at + 5, insert: 'Quantity' }] });
    const before = editor.getValue(); checkbox.click(); const after = editor.getValue();
    editor.undo(); return { before, after, undone: editor.getValue() };
  }, NOTE);
  expect(result.before).toBe('Inserted paragraph.\n\n' + original.replace('Value', 'Quantity'));
  expect(result.after).toBe(result.before.replace('[ ]', '[x]'));
  expect(result.undone).toBe(result.before);
});

test('preserves mixed HTML and Markdown clipboard content', async ({ app: page, context }) => {
  await start(page);
  await page.evaluate(() => { const v = window.__tessera!.workspace.activeEditor()!.cm; v.dispatch({ selection: { anchor: v.state.doc.length } }); v.focus(); });
  await paste(page, 'Introduction\nA\tB\nConclusion', '<p>Introduction</p><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><p>Conclusion</p>');
  expect(await value(page)).toContain('Introduction'); expect(await value(page)).toContain('Conclusion');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const clipboard = '| A | B |\n| --- | --- |\n| one | two |\nKeep | this | SECRET';
  await page.evaluate(async text => {
    const v = window.__tessera!.workspace.activeEditor()!.cm;
    v.dispatch({ changes: { from: v.state.doc.length, insert: '\n\n' }, selection: { anchor: v.state.doc.length + 2 } }); v.focus(); await navigator.clipboard.writeText(text);
  }, clipboard);
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => value(page)).toContain(clipboard);
});

test('preserves image DOM and resources when another pane edits a cell', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'needs two panes side by side; the phone shows one leaf');
  const table = '| Image | Value |\n| --- | --- |\n' + Array.from({ length: 10 }, (_, row) => `| ![Pear](Table%20image.svg) | value ${row} |`).join('\n');
  await start(page);
  await page.evaluate(async ({ path, table }) => {
    const app = window.__tessera!;
    await app.vault.create('Table image.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'));
    app.workspace.activeEditor()!.setValue(table);
    await app.workspace.openFile(path, { target: 'split-right' });
  }, { path: NOTE, table });
  await expect(page.locator('.lp-table-widget')).toHaveCount(2);
  await expect(page.locator('.lp-table-widget').first().locator('img')).toHaveCount(10);
  for (const editing of [false, true]) {
    const first = page.locator('.lp-table-widget').first();
    if (editing) await first.locator('.lp-cell[data-row="1"][data-col="1"]').click();
    const result = await first.evaluate(async (root, { path, editing }) => {
      const app = window.__tessera!, original = app.vault.resourceUrl, images = [...root.querySelectorAll('img')];
      let requests = 0; app.vault.resourceUrl = function(path) { requests++; return original.call(this, path); };
      try {
        const editor = app.workspace.leavesForFile(path)[1].editor!, text = editor.getValue(), at = text.indexOf(editing ? 'changed 0' : 'value 0');
        editor.cm.dispatch({ changes: { from: at, to: at + (editing ? 9 : 7), insert: editing ? 'changed again' : 'changed 0' } });
        await new Promise(resolve => requestAnimationFrame(resolve));
        return { requests, images: images.length, preserved: images.every((image, i) => root.querySelectorAll('img')[i] === image) };
      } finally { app.vault.resourceUrl = original; }
    }, { path: NOTE, editing });
    expect(result.images).toBe(10); expect(result.requests).toBe(0); expect(result.preserved).toBe(true);
    await expect(first.locator('.lp-cell[data-row="0"][data-col="1"]')).toHaveText(editing ? 'changed again' : 'changed 0');
  }
});

test('edits blockquote tables inside list items without losing prefixes', async ({ app: page }) => {
  await start(page, '- > | A | B |\n  > | --- | --- |\n  > | value | other |');
  await expect(cell(page, -1, 0)).toHaveText('A'); await expect(cell(page, 0, 1)).toHaveText('other');
  await replace(page, 0, 1, 'edited'); await page.keyboard.press('Escape');
  await command(page, 'row-after'); await page.keyboard.press('Escape');
  const text = await value(page);
  expect(text.split('\n').map(line => line.slice(0, line.indexOf('|')))).toEqual(['- > ', '  > ', '  > ', '  > ']);
  expect(text).toContain('edited');
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
  await expect(page.locator('.md-reading .lp-cell[data-row="0"][data-col="1"]')).toHaveText('edited');
});

test('renders nested tables and preserves prefixes after edits', async ({ app: page }) => {
  await start(page, '# Nested\n\n> [!note] Fruit\n> | Name | Count |\n> | --- | --- |\n> | Pear | 2 |\n\n- | Name | Count |\n  | --- | --- |\n  | Plum | 3 |\n');
  await expect(page.locator('.lp-table-widget')).toHaveCount(2);
  await page.locator('.lp-table-widget').first().locator('.lp-cell[data-row="0"][data-col="0"]').click();
  await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.insertText('Peach'); await page.keyboard.press('Tab');
  expect(await value(page)).toMatch(/> \| Peach\s*\|/);
});

test('keeps cell edits synchronized across panes and external changes', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'needs two panes side by side; the phone shows one leaf');
  await start(page);
  await page.evaluate(async p => { const app = window.__tessera!; await app.workspace.openFile(p, { target: 'split-right' }); }, NOTE);
  await expect(page.locator('.lp-table-widget')).toHaveCount(2);
  const first = page.locator('.lp-table-widget').first().locator('.lp-cell[data-row="0"][data-col="0"]');
  await first.click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.insertText('Local');
  await page.evaluate(p => {
    const view = window.__tessera!.workspace.leavesForFile(p)[1].editor!.cm, text = view.state.doc.toString(), from = text.indexOf('Pear');
    view.dispatch({ changes: { from, to: from + 4, insert: 'Remote' } });
  }, NOTE);
  await page.keyboard.insertText(' typing'); await page.keyboard.press('Tab');
  const values = await page.evaluate(p => window.__tessera!.workspace.leavesForFile(p).map(l => l.editor!.getValue()), NOTE);
  expect(values[0]).toBe(values[1]); expect(values[0]).toContain('Local typing'); expect(values[0]).toContain('Remote');
  await page.evaluate(async p => {
    const app = window.__tessera!; await app.workspace.leavesForFile(p)[0].editor!.save?.();
    const disk = await app.vault.read(p); await app.vault.modify(p, disk.replace('Remote', 'External'));
  }, NOTE);
  await expect.poll(() => page.evaluate(p => window.__tessera!.workspace.leavesForFile(p)[0].editor!.getValue(), NOTE)).toContain('External');
  await page.keyboard.insertText(' synchronized');
  expect(await page.evaluate(p => window.__tessera!.workspace.leavesForFile(p)[0].editor!.getValue(), NOTE)).toContain('synchronized');
  await page.evaluate(p => {
    const view = window.__tessera!.workspace.leavesForFile(p)[1].editor!.cm, from = view.state.doc.toString().indexOf('| Local');
    view.dispatch({ changes: { from, insert: '| Inserted | 7 |\n' } });
  }, NOTE);
  await expect(page.locator('.lp-table-widget').first().locator('.lp-cell[data-row="1"][data-col="1"] .cm-content')).toBeFocused();
  await page.keyboard.insertText(' after insertion');
  const merged = await page.evaluate(p => window.__tessera!.workspace.leavesForFile(p)[0].editor!.getValue(), NOTE);
  expect(merged).toMatch(/Local typing\s*\|[^\n]*synchronized after insertion/);
});

test('fits all skins in light and dark with visible keyboard focus', async ({ app: page }, info) => {
  test.setTimeout(120_000); await start(page);
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate(s => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await cell(page, 0, 0).focus();
      await expect(cell(page, 0, 0)).toBeFocused();
      const overflow = await page.locator('.lp-table-widget').evaluate(el => el.getBoundingClientRect().right > document.documentElement.clientWidth); expect(overflow).toBe(false);
      const contrast = await page.locator('.lp-table-widget').evaluate(root => {
        const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const rgba = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); const a = [...ctx.getImageData(0, 0, 1, 1).data]; a[3] /= 255; return a; };
        const over = (f: number[], b: number[]) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3]));
        const lum = (c: number[]) => c.map(x => x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
        return ['.lp-table-toolbar button', '.lp-cell', '.lp-table-handle'].map(selector => {
          const el = root.querySelector(selector)!, layers: number[][] = [];
          for (let p: Element | null = el; p; p = p.parentElement) { const c = rgba(getComputedStyle(p).backgroundColor); layers.push(c); if (c[3] === 1) break; }
          const bg = layers.reverse().reduce((acc, c) => over(c, acc), [255, 255, 255]);
          const fg = over(rgba(getComputedStyle(el).color), bg), a = lum(fg), b = lum(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      });
      expect(Math.min(...contrast), `${skin || 'default'} ${scheme}`).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: info.outputPath(`table-${skin.replace(':', '-') || 'default'}-${scheme}.png`) });
    }
  }
});
