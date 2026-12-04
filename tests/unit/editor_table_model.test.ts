import { describe, expect, it } from 'vitest';
import {
  deleteColumn,
  deleteRow,
  emptyTable,
  insertColumn,
  insertRow,
  moveColumn,
  moveRow,
  normalize,
  parseTable,
  serializeTable,
  setAlign,
  setCell,
  sortByColumn,
  splitRow,
  type TableModel,
} from '@/editor/logic/tableModel';

const sample = (): TableModel => ({
  header: ['Name', 'Qty'],
  aligns: [null, 'right'],
  rows: [
    ['pear', '10'],
    ['apple', '2'],
  ],
  prefix: '',
});

describe('splitRow', () => {
  it('drops empty outer cells and trims', () => {
    expect(splitRow('| a | b |')).toEqual(['a', 'b']);
    expect(splitRow('a | b')).toEqual(['a', 'b']);
    expect(splitRow('  | a |  b  ')).toEqual(['a', 'b']);
  });
  it('keeps inner empty cells', () => {
    expect(splitRow('| a | | c |')).toEqual(['a', '', 'c']);
    expect(splitRow('||')).toEqual(['']);
  });
  it('keeps escaped pipes in the cell text', () => {
    expect(splitRow('| [[Note\\|alias]] | b |')).toEqual(['[[Note\\|alias]]', 'b']);
    expect(splitRow('| a \\| b |')).toEqual(['a \\| b']);
  });
  it('does not treat a trailing escaped pipe as an outer pipe', () => {
    expect(splitRow('| a | b \\|')).toEqual(['a', 'b \\|']);
  });
  it('treats an escaped backslash before a pipe as a real separator', () => {
    expect(splitRow('| a \\\\| b |')).toEqual(['a \\\\', 'b']);
  });
});

describe('parseTable', () => {
  it('parses header, alignments and rows', () => {
    const m = parseTable('| A | B | C | D |\n| --- | :-- | :-: | --: |\n| 1 | 2 | 3 | 4 |');
    expect(m).toMatchObject({
      header: ['A', 'B', 'C', 'D'],
      aligns: [null, 'left', 'center', 'right'],
      rows: [['1', '2', '3', '4']],
      prefix: '',
    });
  });
  it('accepts rows without outer pipes', () => {
    const m = parseTable('A | B\n--|--\n1 | 2');
    expect(m?.header).toEqual(['A', 'B']);
    expect(m?.rows).toEqual([['1', '2']]);
  });
  it('returns null when line 2 is not a delimiter row', () => {
    expect(parseTable('| A | B |\n| x | y |')).toBeNull();
    expect(parseTable('| A | B |')).toBeNull();
    expect(parseTable('')).toBeNull();
    expect(parseTable('| A |\n| - - |')).toBeNull();
  });
  it('returns null when header and delimiter column counts differ', () => {
    expect(parseTable('| A | B |\n| --- |')).toBeNull();
  });
  it('rejects a pipe-less one-column delimiter (setext heading)', () => {
    expect(parseTable('Title\n---')).toBeNull();
    expect(parseTable('| Title |\n| --- |')).not.toBeNull();
  });
  it('pads short rows and truncates long rows', () => {
    const m = parseTable('| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |')!;
    expect(m.rows).toEqual([
      ['1', ''],
      ['1', '2'],
    ]);
  });
  it('ignores trailing newlines and blank lines', () => {
    const m = parseTable('| A |\n| - |\n| 1 |\n\n')!;
    expect(m.rows).toEqual([['1']]);
  });
  it('handles CRLF input', () => {
    expect(parseTable('| A |\r\n| - |\r\n| 1 |\r\n')?.rows).toEqual([['1']]);
  });
  it('detects a blockquote prefix and strips it from every line', () => {
    const m = parseTable('> | A | B |\n> | - | - |\n> | 1 | 2 |')!;
    expect(m.prefix).toBe('> ');
    expect(m.header).toEqual(['A', 'B']);
    expect(m.rows).toEqual([['1', '2']]);
  });
  it('detects indentation as the prefix', () => {
    const m = parseTable('  | A |\n  | - |\n  | 1 |')!;
    expect(m.prefix).toBe('  ');
    expect(m.rows).toEqual([['1']]);
  });
  it('keeps wikilink aliases with escaped pipes', () => {
    const m = parseTable('| Link |\n| --- |\n| [[Note\\|alias]] |')!;
    expect(m.rows).toEqual([['[[Note\\|alias]]']]);
  });
});

describe('serializeTable', () => {
  it('pads columns to equal width with outer pipes', () => {
    expect(serializeTable(sample())).toBe(
      ['| Name  | Qty |', '| ----- | --: |', '| pear  |  10 |', '| apple |   2 |'].join('\n'),
    );
  });
  it('renders every delimiter form', () => {
    const m: TableModel = { header: ['a', 'b', 'c', 'd'], aligns: [null, 'left', 'center', 'right'], rows: [], prefix: '' };
    expect(serializeTable(m).split('\n')[1]).toBe('| --- | :-- | :-: | --: |');
  });
  it('centers cell text for center alignment', () => {
    const m: TableModel = { header: ['title'], aligns: ['center'], rows: [['ab']], prefix: '' };
    expect(serializeTable(m)).toBe(['| title |', '| :---: |', '|  ab   |'].join('\n'));
  });
  it('counts CJK and emoji as width 2', () => {
    const m: TableModel = { header: ['x'], aligns: [null], rows: [['日本語'], ['🙂']], prefix: '' };
    const lines = serializeTable(m).split('\n');
    expect(lines[0]).toBe('| x      |');
    expect(lines[2]).toBe('| 日本語 |');
    expect(lines[3]).toBe('| 🙂     |');
  });
  it('applies the prefix to every line and has no trailing newline', () => {
    const out = serializeTable({ ...sample(), prefix: '> ' });
    expect(out.split('\n').every((l) => l.startsWith('> | '))).toBe(true);
    expect(out.endsWith('\n')).toBe(false);
  });
  it('normalizes ragged rows and flattens newlines', () => {
    const m: TableModel = { header: ['a', 'b'], aligns: [null], rows: [['1'], ['x\ny', '2', '3']], prefix: '' };
    const out = serializeTable(m).split('\n');
    expect(out).toHaveLength(4);
    expect(out[3]).toBe('| x y | 2   |');
  });
  it('renders empty cells with spaces', () => {
    expect(serializeTable(emptyTable(2, 1))).toBe(['|     |     |', '| --- | --- |', '|     |     |'].join('\n'));
  });
});

describe('round trips', () => {
  const cases: TableModel[] = [
    sample(),
    { header: ['a', 'b', 'c'], aligns: ['left', 'center', 'right'], rows: [['1', '', '3']], prefix: '' },
    { header: ['Link'], aligns: [null], rows: [['[[Note\\|alias]]'], ['a \\| b']], prefix: '' },
    { header: ['h'], aligns: [null], rows: [['日本語']], prefix: '> ' },
    { header: ['h1', 'h2'], aligns: [null, null], rows: [], prefix: '  ' },
  ];
  it.each(cases.map((c, i) => [i, c] as const))('parse(serialize(m)) equals m (case %i)', (_i, m) => {
    expect(parseTable(serializeTable(m))).toMatchObject(m);
  });
  it('serialize(parse(s)) is stable once pretty', () => {
    const pretty = serializeTable(sample());
    expect(serializeTable(parseTable(pretty)!)).toBe(pretty);
  });
  it('escaped wikilink pipes survive a cell edit and reparse', () => {
    const edited = setCell(sample(), 0, 0, '[[Note|alias]]');
    expect(parseTable(serializeTable(edited))?.rows[0][0]).toBe('[[Note\\|alias]]');
  });
});

describe('normalize', () => {
  it('pads and truncates rows and aligns to the header width', () => {
    const m = normalize({ header: ['a', 'b'], aligns: ['left', 'right', 'center'], rows: [['1'], ['1', '2', '3']], prefix: '' });
    expect(m.aligns).toEqual(['left', 'right']);
    expect(m.rows).toEqual([
      ['1', ''],
      ['1', '2'],
    ]);
  });
  it('pads aligns with null', () => {
    expect(normalize({ header: ['a', 'b'], aligns: [], rows: [], prefix: '' }).aligns).toEqual([null, null]);
  });
});

describe('row operations', () => {
  it('insertRow adds an empty row at the index', () => {
    const m = insertRow(sample(), 1);
    expect(m.rows).toEqual([['pear', '10'], ['', ''], ['apple', '2']]);
  });
  it('insertRow clamps the index', () => {
    expect(insertRow(sample(), 99).rows[2]).toEqual(['', '']);
    expect(insertRow(sample(), -5).rows[0]).toEqual(['', '']);
  });
  it('deleteRow removes a row and ignores out-of-range indexes', () => {
    expect(deleteRow(sample(), 0).rows).toEqual([['apple', '2']]);
    expect(deleteRow(sample(), 7).rows).toHaveLength(2);
  });
  it('moveRow reorders rows', () => {
    const m = { ...sample(), rows: [['a', '1'], ['b', '2'], ['c', '3']] };
    expect(moveRow(m, 0, 2).rows.map((r) => r[0])).toEqual(['b', 'c', 'a']);
    expect(moveRow(m, 2, 0).rows.map((r) => r[0])).toEqual(['c', 'a', 'b']);
    expect(moveRow(m, 5, 0).rows.map((r) => r[0])).toEqual(['a', 'b', 'c']);
  });
});

describe('column operations', () => {
  it('insertColumn adds an empty header cell, null align and empty cells', () => {
    const m = insertColumn(sample(), 1);
    expect(m.header).toEqual(['Name', '', 'Qty']);
    expect(m.aligns).toEqual([null, null, 'right']);
    expect(m.rows[0]).toEqual(['pear', '', '10']);
  });
  it('insertColumn appends at the end', () => {
    expect(insertColumn(sample(), 2).header).toEqual(['Name', 'Qty', '']);
    expect(insertColumn(sample(), 50).header).toEqual(['Name', 'Qty', '']);
  });
  it('deleteColumn removes the column everywhere', () => {
    const m = deleteColumn(sample(), 0);
    expect(m.header).toEqual(['Qty']);
    expect(m.aligns).toEqual(['right']);
    expect(m.rows).toEqual([['10'], ['2']]);
  });
  it('deleteColumn never removes the last column', () => {
    const one = deleteColumn(sample(), 0);
    expect(deleteColumn(one, 0).header).toEqual(['Qty']);
  });
  it('moveColumn moves header, aligns and cells together', () => {
    const m = moveColumn(sample(), 1, 0);
    expect(m.header).toEqual(['Qty', 'Name']);
    expect(m.aligns).toEqual(['right', null]);
    expect(m.rows[0]).toEqual(['10', 'pear']);
  });
  it('setAlign changes one column', () => {
    expect(setAlign(sample(), 0, 'center').aligns).toEqual(['center', 'right']);
    expect(setAlign(sample(), 0, null).aligns).toEqual([null, 'right']);
    expect(setAlign(sample(), 9, 'left').aligns).toEqual([null, 'right']);
  });
});

describe('setCell', () => {
  it('edits body cells and the header (row -1)', () => {
    expect(setCell(sample(), 1, 0, 'plum').rows[1]).toEqual(['plum', '2']);
    expect(setCell(sample(), -1, 1, 'Count').header).toEqual(['Name', 'Count']);
  });
  it('turns newlines into spaces', () => {
    expect(setCell(sample(), 0, 0, 'a\nb\r\nc').rows[0][0]).toBe('a b c');
  });
  it('escapes unescaped pipes only', () => {
    expect(setCell(sample(), 0, 0, 'a|b').rows[0][0]).toBe('a\\|b');
    expect(setCell(sample(), 0, 0, 'a\\|b').rows[0][0]).toBe('a\\|b');
    expect(setCell(sample(), 0, 0, '[[N|x]] | y').rows[0][0]).toBe('[[N\\|x]] \\| y');
  });
  it('ignores out-of-range targets', () => {
    expect(setCell(sample(), 9, 0, 'x')).toEqual(sample());
    expect(setCell(sample(), 0, 9, 'x')).toEqual(sample());
  });
});

describe('sortByColumn', () => {
  it('sorts numerically aware, ascending and descending', () => {
    const asc = sortByColumn(sample(), 1, 'asc');
    expect(asc.rows.map((r) => r[1])).toEqual(['2', '10']);
    expect(sortByColumn(sample(), 1, 'desc').rows.map((r) => r[1])).toEqual(['10', '2']);
  });
  it('sorts text ignoring case', () => {
    const m = { ...sample(), rows: [['b', ''], ['A', ''], ['c', '']] };
    expect(sortByColumn(m, 0, 'asc').rows.map((r) => r[0])).toEqual(['A', 'b', 'c']);
  });
  it('keeps empty cells last in both directions', () => {
    const m = { ...sample(), rows: [['', '1'], ['b', '2'], ['a', '3']] };
    expect(sortByColumn(m, 0, 'asc').rows.map((r) => r[0])).toEqual(['a', 'b', '']);
    expect(sortByColumn(m, 0, 'desc').rows.map((r) => r[0])).toEqual(['b', 'a', '']);
  });
  it('is stable for equal keys', () => {
    const m = { ...sample(), rows: [['x', '1'], ['x', '2'], ['x', '3']] };
    expect(sortByColumn(m, 0, 'asc').rows.map((r) => r[1])).toEqual(['1', '2', '3']);
  });
});

describe('emptyTable', () => {
  it('builds a blank table', () => {
    const m = emptyTable(3, 2);
    expect(m.header).toEqual(['', '', '']);
    expect(m.aligns).toEqual([null, null, null]);
    expect(m.rows).toEqual([['', '', ''], ['', '', '']]);
    expect(m.prefix).toBe('');
  });
  it('keeps at least one column', () => {
    expect(emptyTable(0, 0).header).toHaveLength(1);
  });
  it('parses back after serializing', () => {
    expect(parseTable(serializeTable(emptyTable(2, 2)))).toMatchObject(emptyTable(2, 2));
  });
});

describe('immutability', () => {
  it('never mutates its input', () => {
    const m = sample();
    const snapshot = structuredClone(m);
    insertRow(m, 0);
    deleteRow(m, 0);
    moveRow(m, 0, 1);
    insertColumn(m, 0);
    deleteColumn(m, 0);
    moveColumn(m, 0, 1);
    setAlign(m, 0, 'left');
    setCell(m, 0, 0, 'z');
    sortByColumn(m, 0, 'asc');
    normalize(m);
    serializeTable(m);
    expect(m).toEqual(snapshot);
  });
  it('returns fresh objects', () => {
    const m = sample();
    expect(normalize(m)).not.toBe(m);
    expect(normalize(m).rows[0]).not.toBe(m.rows[0]);
  });
});
