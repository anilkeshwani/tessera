// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { displayWidth, moveColumn, moveRow, parseTable, serializeTable, setCell, sortByColumn } from '@/editor/logic/tableModel';
import { clipboardCells, cellsToTSV, parseDelimited, pasteRange } from '@/editor/live/tableClipboard';
import { renderCellHtml } from '@/editor/live/tableInline';
import { tableViewState, saveTableView, installTableViews } from '@/editor/live/tableViews';
import { SettingsStore } from '@/core/settings';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';

const source = '| Name | Count |\n| :-- | --: |\n| A | 2 |\n| B | 10 |';

describe('portable table source', () => {
  it.each([
    'A | B\r\n:--|--:\r\nx|y',
    '> | A | B |\n> | :-: | -- |\n> | x |',
    '- | A | B |\n  | --- | --- |\n  | one | two | extra |',
    '>   | A |\n>   | --- |\n>   | end |\n',
  ])('preserves untouched bytes: %s', text => expect(serializeTable(parseTable(text)!)).toBe(text));
  it('preserves CRLF and no final newline on edit', () => {
    const text = source.replace(/\n/g, '\r\n');
    const next = serializeTable(setCell(parseTable(text)!, 0, 0, 'Longer'));
    expect(next.replace(/\r\n/g, '')).not.toContain('\n'); expect(next.endsWith('\n')).toBe(false);
    expect(next.split('\r\n')[1]).toMatch(/\| :--\s+\| --:\s*\|/);
  });
  it('keeps list and quote prefixes through insertions and moves', () => {
    const text = '> - | A | B |\n>   | --- | --- |\n>   | 1 | 2 |\n>   | 3 | 4 |';
    const m = moveColumn(moveRow(parseTable(text)!, 0, 1), 0, 1);
    expect(serializeTable(m).split('\n').map(l => l.slice(0, l.indexOf('|')))).toEqual(['> - ', '>   ', '>   ', '>   ']);
  });
  it('escapes pipes in code and wikilinks once', () => {
    const m = setCell(parseTable(source)!, 0, 0, '`a|b` [[Note|alias]] a\\|b');
    expect(parseTable(serializeTable(m))!.rows[0][0]).toBe('`a\\|b` [[Note\\|alias]] a\\|b');
  });
  it('measures graphemes, combining marks and wide characters', () => {
    expect(displayWidth('日本語')).toBe(6); expect(displayWidth('e\u0301')).toBe(1);
    expect(displayWidth('👨‍👩‍👧‍👦')).toBe(2); expect(displayWidth('🇯🇵')).toBe(2); expect(displayWidth('1️⃣')).toBe(2);
  });
  it('sorts signed decimal numbers and dates', () => {
    const m = parseTable(source)!;
    m.rows = [['-2.5', ''], ['10', ''], ['2.1', ''], ['', '']];
    expect(sortByColumn(m, 0, 'asc').rows.map(r => r[0])).toEqual(['-2.5', '2.1', '10', '']);
    m.rows = [['12/31/2025', ''], ['1/2/2026', ''], ['2/1/2025', '']];
    expect(sortByColumn(m, 0, 'asc').rows.map(r => r[0])).toEqual(['2/1/2025', '12/31/2025', '1/2/2026']);
  });
  it('can write without padding', () => expect(serializeTable(setCell(parseTable(source)!, 0, 0, 'Long'), { align: false }).split('\n')[2]).toBe('| Long | 2 |'));
  it('keeps long delimiter styles aligned when columns move', () => {
    const m = moveColumn(parseTable('| A | B |\n| :-------- | --: |\n| one | two |')!, 0, 1);
    const lines = serializeTable(m).split('\n');
    expect(lines[1]).toContain(':--------');
    expect(lines.map(line => line.length)).toEqual([lines[0].length, lines[0].length, lines[0].length]);
  });
});

describe('range clipboard', () => {
  it('reads quoted CSV with delimiters, escaped quotes and embedded line breaks', () => expect(parseDelimited('a,b\r\n"one, two","a""b\nc"\r\n', ',')).toEqual([['a', 'b'], ['one, two', 'a"b\nc']]));
  it('reads TSV and writes quoted values', () => {
    const values = [['one\ntwo', 'a\tb'], ['x', 'y']]; expect(parseDelimited(cellsToTSV(values), '\t')).toEqual(values);
  });
  it('reads an HTML table with spans and breaks without active content', () => expect(clipboardCells('', '<table><tr><th colspan="2">Name</th></tr><tr><td>A<br>B</td><td><b>C</b></td></tr></table>')).toEqual([['Name', ''], ['A\nB', 'C']]));
  it('expands a range and converts multiline cells to br', () => {
    const m = pasteRange(parseTable(source)!, 1, 1, [['X\nY', 'a|b'], ['Z', 'Q']]);
    expect(m.header).toHaveLength(3); expect(m.rows).toHaveLength(3); expect(m.rows[1]).toEqual(['B', 'X<br>Y', 'a\\|b']);
  });
  it('leaves ordinary prose alone', () => expect(clipboardCells('A sentence, with a comma.')).toBeNull());
});

describe('cell rendering', () => {
  it('renders inline syntax, independent checkboxes and portable lists', () => {
    const el = document.createElement('div'); el.innerHTML = renderCellHtml('**bold** `a\\|b` [[Note\\|alias]] #tag $x$ ==mark== [^ref] [ ] one [x] two<br>- first<br>- second');
    expect(el.querySelector('strong')?.textContent).toBe('bold'); expect(el.querySelector('code')?.textContent).toBe('a|b');
    expect(el.querySelector('a.internal-link')?.textContent).toBe('alias'); expect(el.querySelector('.tag')).not.toBeNull();
    expect(el.querySelector('.md-math')).not.toBeNull(); expect(el.querySelector('mark')?.textContent).toBe('mark');
    expect(el.querySelectorAll('input')).toHaveLength(2); expect(el.querySelectorAll('li')).toHaveLength(2);
  });
  it('keeps code text inert', () => {
    const html = renderCellHtml('`[x] <br> [[Note]]` <script>alert(1)</script>');
    expect(html).not.toContain('<input'); expect(html).not.toContain('<script>'); expect(html).not.toContain('<br>');
  });
  it('keeps breaks inside multi-backtick code spans literal', () => {
    const el = document.createElement('div'); el.innerHTML = renderCellHtml('``a`<br>- literal``<br>- item');
    expect(el.querySelector('code')?.textContent).toBe('a`<br>- literal');
    expect(el.querySelectorAll('li')).toHaveLength(1);
  });
  it('routes Markdown links and local images through the vault', () => {
    const el = document.createElement('div'); el.innerHTML = renderCellHtml('[read](Orchard%20handbook.md) ![pear](pear.png)');
    expect(el.querySelector('a')?.getAttribute('data-href')).toBe('Orchard handbook.md');
    expect(el.querySelector('.internal-embed')?.getAttribute('data-src')).toBe('pear.png');
  });
});

describe('table view state', () => {
  it('finds widths after edits above a table and follows rename and deletion', async () => {
    const fs = new MemoryFS('Tables'); const vault = new Vault(fs); await vault.load(); await vault.create('A.md', source);
    const app = { settings: new SettingsStore(fs), vault } as App;
    const stop = installTableViews(app), old = tableViewState(app, 'A.md', 10, ['Name']);
    saveTableView(app, 'A.md', old, { ...old, widths: [230] });
    expect(tableViewState(app, 'A.md', 100, ['Name']).widths).toEqual([230]);
    await vault.rename('A.md', 'B.md'); expect(tableViewState(app, 'B.md', 100, ['Name']).widths).toEqual([230]);
    await vault.delete('B.md', 'permanent'); expect(tableViewState(app, 'B.md', 100, ['Name']).widths).toEqual([]); stop(); vault.dispose(); await app.settings.flush();
  });
});
