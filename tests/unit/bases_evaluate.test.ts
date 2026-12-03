import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createRows, evaluateBase, parseBase, toStr, type BaseDefinition } from '@/features/bases/engine';
import { makeSource, type TestNote } from './bases_testkit';

const NOW = new Date(2024, 5, 15, 12, 0, 0);
const notes: TestNote[] = [
  { path: 'Books/Dune.md', fm: { price: 10, age: 40, status: 'Done', rating: 5, due_date: '2024-01-01', author: '[[Herbert]]' }, tags: ['#book', '#scifi'], links: ['Textbook'], mtime: Date.UTC(2024, 5, 14) },
  { path: 'Books/Emma.md', fm: { price: 6, age: 200, status: 'Reading', rating: 3, due_date: '2024-07-01' }, tags: ['#book'], mtime: Date.UTC(2024, 5, 1) },
  { path: 'Books/Ulysses.md', fm: { price: 30, age: 100, status: 'Planned', rating: 4 }, tags: ['#book/classic'], mtime: Date.UTC(2024, 4, 1) },
  { path: 'Required Reading/Intro.md', fm: { price: 3, age: 3, status: 'done' }, tags: [] },
  { path: 'Notes/Zed.md', fm: { price: 2, age: 1, status: 'Planned' }, tags: ['#tag'] },
  { path: 'Notes/alpha.md', fm: { status: 'Reading', rating: 3 }, tags: [] },
  { path: 'Textbook.md', fm: {}, tags: [] },
  { path: 'Herbert.md', fm: { born: 1920 } },
  { path: 'img/pic.png' },
];
const source = makeSource(notes, { due_date: 'date' });
const rows = createRows(source);

function run(yaml: string, view?: string | number, thisPath?: string) {
  const def = parseBase(yaml);
  expect(def.errors).toEqual([]);
  return evaluateBase(def, view, rows, { source, now: NOW, thisPath });
}
const paths = (r: { rows: { path: string }[] }) => r.rows.map((x) => x.path);

describe('filters', () => {
  it('returns every file without a filter, sorted by name', () => {
    const r = run('views:\n  - type: table\n    name: T\n');
    expect(r.total).toBe(9);
    expect(r.rows[0].path).toBe('Notes/alpha.md');
    expect(r.columns.map((c) => c.id)).toEqual(['file.name']);
  });
  it('applies a global filter string', () => {
    const r = run('filters: file.ext == "md" && price > 5\nviews:\n  - type: table\n    name: T\n    order: [file.name, price]\n');
    expect(paths(r)).toEqual(['Books/Dune.md', 'Books/Emma.md', 'Books/Ulysses.md']);
    expect(r.rows[0].cells).toEqual(['Dune.md', 10]);
  });
  it('combines global and view filters with AND', () => {
    const r = run('filters: file.hasTag("book")\nviews:\n  - type: table\n    name: T\n    filters: price < 20\n');
    expect(paths(r)).toEqual(['Books/Dune.md', 'Books/Emma.md']);
  });
  it('handles and, or and not nesting', () => {
    const r = run(`filters:
  and:
    - file.ext == "md"
    - or:
        - file.hasTag("scifi")
        - and:
            - status == "Planned"
            - not:
                - file.inFolder("Notes")
views:
  - type: table
    name: T
`);
    expect(paths(r).sort()).toEqual(['Books/Dune.md', 'Books/Ulysses.md']);
  });
  it('not excludes rows where any listed condition is true', () => {
    const r = run('filters:\n  and:\n    - file.ext == "md"\n    - not:\n        - file.hasTag("book")\n        - file.inFolder("Notes")\nviews:\n  - type: table\n    name: T\n');
    expect(paths(r).sort()).toEqual(['Herbert.md', 'Required Reading/Intro.md', 'Textbook.md']);
  });
  it('treats empty groups as no constraint and bad statements as false', () => {
    expect(run('filters:\n  and: []\nviews:\n  - name: T\n').total).toBe(9);
    const r = run('filters: price >\nviews:\n  - name: T\n');
    expect(r.total).toBe(0);
    expect(r.errors[0]).toMatch(/filter "price >"/);
  });
  it('runtime errors in a statement exclude the row', () => {
    const r = run('filters: \'status - 1 > 0\'\nviews:\n  - name: T\n');
    expect(r.total).toBe(0);
  });
  it('filters by links and backlinks', () => {
    expect(paths(run('filters: file.hasLink("Textbook")\nviews:\n  - name: T\n'))).toEqual(['Books/Dune.md']);
    expect(paths(run('filters: file.backlinks.length > 0\nviews:\n  - name: T\n')).sort()).toEqual(['Textbook.md']);
  });
  it('filters on dates relative to now', () => {
    expect(paths(run('filters: file.mtime > now() - "1 week"\nviews:\n  - name: T\n'))).toEqual(['Books/Dune.md']);
    expect(paths(run('filters: due_date < today()\nviews:\n  - name: T\n'))).toEqual(['Books/Dune.md']);
  });
  it('binds this to the containing note', () => {
    const r = run('filters: file.hasLink(this)\nviews:\n  - name: T\n', 0, 'Textbook.md');
    expect(paths(r)).toEqual(['Books/Dune.md']);
    const own = run('filters: file.folder == this.folder\nviews:\n  - name: T\n', 0, 'Books/Dune.md');
    expect(paths(own)).toEqual(['Books/Dune.md', 'Books/Emma.md', 'Books/Ulysses.md']);
  });
});

describe('sorting', () => {
  const base = (sort: string) => `filters: file.hasTag("book")\nviews:\n  - name: T\n    order: [file.name, price]\n    sort:\n${sort}`;
  it('sorts ascending and descending by a property', () => {
    expect(paths(run(base('      - property: price\n        direction: ASC\n')))).toEqual(['Books/Emma.md', 'Books/Dune.md', 'Books/Ulysses.md']);
    expect(paths(run(base('      - property: price\n        direction: DESC\n')))).toEqual(['Books/Ulysses.md', 'Books/Dune.md', 'Books/Emma.md']);
  });
  it('sorts by several keys and puts empty values last in both directions', () => {
    const r = run('filters: file.ext == "md" && file.folder != ""\nviews:\n  - name: T\n    sort:\n      - property: rating\n        direction: DESC\n      - property: file.name\n        direction: ASC\n');
    expect(paths(r).slice(0, 4)).toEqual(['Books/Dune.md', 'Books/Ulysses.md', 'Notes/alpha.md', 'Books/Emma.md']);
    expect(paths(r).slice(4).sort()).toEqual(['Notes/Zed.md', 'Required Reading/Intro.md']);
    const asc = run('filters: file.ext == "md" && file.folder != ""\nviews:\n  - name: T\n    sort:\n      - property: rating\n        direction: ASC\n');
    expect(paths(asc).slice(-2)).toEqual(expect.arrayContaining(['Notes/Zed.md']));
    expect(asc.rows[0].path).not.toBe('Notes/Zed.md');
  });
  it('sorts names case-insensitively and by formulas and dates', () => {
    const r = run('filters: file.folder == "Notes"\nviews:\n  - name: T\n');
    expect(paths(r)).toEqual(['Notes/alpha.md', 'Notes/Zed.md']);
    const f = run('filters: file.hasTag("book")\nformulas:\n  neg: "0 - price"\nviews:\n  - name: T\n    sort:\n      - property: formula.neg\n        direction: ASC\n');
    expect(paths(f)[0]).toBe('Books/Ulysses.md');
    const d = run('filters: file.hasTag("book")\nviews:\n  - name: T\n    sort:\n      - property: file.mtime\n        direction: DESC\n');
    expect(paths(d)[0]).toBe('Books/Dune.md');
  });
});

describe('limit, order and labels', () => {
  it('limits after sorting and reports the unlimited total', () => {
    const r = run('filters: file.hasTag("book")\nviews:\n  - name: T\n    limit: 2\n');
    expect(r.rows).toHaveLength(2);
    expect(r.total).toBe(3);
  });
  it('builds columns from order with display names', () => {
    const r = run('properties:\n  price:\n    displayName: Cost\n  file.ext:\n    displayName: Ext\nviews:\n  - name: T\n    order: [file.name, price, file.ext, note.age, formula.x, file.size]\nformulas:\n  x: age + 1\n');
    expect(r.columns.map((c) => [c.kind, c.name, c.label])).toEqual([
      ['file', 'name', 'Name'], ['note', 'price', 'Cost'], ['file', 'ext', 'Ext'], ['note', 'age', 'age'], ['formula', 'x', 'x'], ['file', 'size', 'file size'],
    ]);
  });
  it('picks views by name, case-insensitively, falling back to the first', () => {
    const y = 'views:\n  - name: A\n    order: [file.name]\n  - name: B\n    order: [file.path]\n';
    expect(run(y, 'b').columns[0].id).toBe('file.path');
    expect(run(y, 'zzz').columns[0].id).toBe('file.name');
    expect(run(y, 1).columns[0].id).toBe('file.path');
  });
  it('evaluates formulas per row and reports syntax errors', () => {
    const r = run('filters: file.hasTag("book")\nformulas:\n  ppu: "(price / age).toFixed(2)"\n  bad: "1 +"\nviews:\n  - name: T\n    order: [file.name, formula.ppu, formula.bad]\n    sort:\n      - property: file.name\n        direction: ASC\n');
    expect(r.rows[0].cells).toEqual(['Dune.md', '0.25', null]);
    expect(r.errors.some((e) => e.includes('formula.bad'))).toBe(true);
  });
});

describe('grouping', () => {
  const y = (extra = '') => `filters: file.ext == "md" && file.folder != ""\nviews:\n  - name: T\n    order: [file.name, price]\n    groupBy:\n      property: status\n      direction: ASC\n${extra}`;
  it('groups rows, sorted by key, with empty values last', () => {
    const r = run(y());
    expect(r.groups!.map((g) => g.label)).toEqual(['Done', 'done', 'Planned', 'Reading']);
    // "Done" and "done" are separate groups that sort as equal, so they keep row order.
    expect(r.groups!.find((g) => g.label === 'Planned')!.rows.map((x) => x.path)).toEqual(['Books/Ulysses.md', 'Notes/Zed.md']);
    expect(r.rows).toHaveLength(6);
  });
  it('sorts descending', () => {
    expect(run(y().replace('ASC', 'DESC')).groups!.map((g) => g.label)).toEqual(['Reading', 'Planned', 'Done', 'done']);
  });
  it('collects rows without a value in a None group at the end', () => {
    const r = run('filters: file.ext == "md"\nviews:\n  - name: T\n    groupBy:\n      property: status\n      direction: ASC\n');
    const last = r.groups![r.groups!.length - 1];
    expect(last.key).toBeNull();
    expect(last.label).toBe('None');
    expect(last.rows.map((x) => x.path).sort()).toEqual(['Herbert.md', 'Textbook.md']);
  });
  it('applies groupOrder to order and hide groups', () => {
    const r = run(y('    groupOrder: [Reading, Planned]\n'));
    expect(r.groups!.map((g) => g.label)).toEqual(['Reading', 'Planned']);
    expect(run(y('    groupOrder: []\n')).groups).toEqual([]);
    const withNull = run('filters: file.ext == "md"\nviews:\n  - name: T\n    groupBy:\n      property: status\n    groupOrder: [null, Done]\n');
    expect(withNull.groups!.map((g) => g.label)).toEqual(['None', 'Done']);
  });
  it('groups by file and formula properties and numbers', () => {
    expect(run('views:\n  - name: T\n    groupBy:\n      property: file.ext\n').groups!.map((g) => g.label)).toEqual(['md', 'png']);
    const r = run('filters: file.hasTag("book")\nformulas:\n  big: "if(price > 8, \\"big\\", \\"small\\")"\nviews:\n  - name: T\n    groupBy:\n      property: formula.big\n');
    expect(r.groups!.map((g) => g.label)).toEqual(['big', 'small']);
    const n = run('filters: file.hasTag("book")\nviews:\n  - name: T\n    groupBy:\n      property: note.age\n      direction: DESC\n');
    expect(n.groups!.map((g) => g.label)).toEqual(['200', '100', '40']);
  });
  it('limits total rows across groups', () => {
    const r = run(y('    limit: 3\n'));
    expect(r.rows).toHaveLength(3);
  });
  it('keeps sort order inside groups', () => {
    const r = run(y('    sort:\n      - property: file.name\n        direction: DESC\n'));
    expect(r.groups!.find((g) => g.label === 'Planned')!.rows.map((x) => x.path)).toEqual(['Notes/Zed.md', 'Books/Ulysses.md']);
  });
});

describe('summaries', () => {
  const y = (summaries: string, group = '') => `filters: file.hasTag("book")\nsummaries:\n  mean2: 'values.mean().round(1)'\n  count: 'values.length'\nviews:\n  - name: T\n    order: [file.name, price, status, due_date, rating, file.mtime]\n${group}    summaries:\n${summaries}`;
  const val = (r: ReturnType<typeof run>, col: string) => r.summaries[r.columns.findIndex((c) => c.id === col)]?.value;
  it('computes numeric summaries', () => {
    const body = (name: string) => run(y(`      price: ${name}\n`));
    expect(val(body('Average'), 'price')).toBeCloseTo(15.3333, 3);
    expect(val(body('Sum'), 'price')).toBe(46);
    expect(val(body('Min'), 'price')).toBe(6);
    expect(val(body('Max'), 'price')).toBe(30);
    expect(val(body('Range'), 'price')).toBe(24);
    expect(val(body('Median'), 'price')).toBe(10);
    expect(val(body('Stddev'), 'price')).toBeCloseTo(10.0, 0);
  });
  it('computes date summaries', () => {
    const r = run(y('      due_date: Earliest\n      file.mtime: Latest\n'));
    expect(val(r, 'due_date')).toEqual(new Date(2024, 0, 1));
    expect(toStr(val(r, 'file.mtime') ?? null)).toBe(toStr(new Date(Date.UTC(2024, 5, 14))));
    const range = run(y('      due_date: Range\n'));
    expect(toStr(val(range, 'due_date') ?? null)).toMatch(/^18[12]d/);
  });
  it('computes counts', () => {
    const r = run(y('      status: Unique\n      due_date: Empty\n      rating: Filled\n'));
    expect(val(r, 'status')).toBe(3);
    expect(val(r, 'due_date')).toBe(1);
    expect(val(r, 'rating')).toBe(3);
  });
  it('counts checked values', () => {
    const src = makeSource([{ path: 'a.md', fm: { ok: true } }, { path: 'b.md', fm: { ok: false } }, { path: 'c.md', fm: { ok: true } }]);
    const def = parseBase('views:\n  - name: T\n    order: [ok]\n    summaries:\n      ok: Checked\n');
    expect(evaluateBase(def, 0, createRows(src), { source: src }).summaries[0]?.value).toBe(2);
    def.views[0].summaries = { ok: 'Unchecked' };
    expect(evaluateBase(def, 0, createRows(src), { source: src }).summaries[0]?.value).toBe(1);
  });
  it('runs custom summaries over values', () => {
    expect(val(run(y('      price: mean2\n')), 'price')).toBe(15.3);
    expect(val(run(y('      price: count\n')), 'price')).toBe(3);
  });
  it('summarizes each group and the whole result', () => {
    const r = run(y('      price: Sum\n', '    groupBy:\n      property: status\n'));
    expect(r.groups!.map((g) => g.summaries[1]?.value)).toEqual([10, 30, 6]);
    expect(val(r, 'price')).toBe(46);
  });
  it('returns null for unknown summaries and empty input', () => {
    expect(val(run(y('      price: Nope\n')), 'price')).toBeNull();
    const r = run('filters: file.hasTag("zzz")\nviews:\n  - name: T\n    order: [price]\n    summaries:\n      price: Average\n');
    expect(r.summaries[0]?.value).toBeNull();
  });
});

describe('the reference example', () => {
  const def: BaseDefinition = parseBase(readFileSync(new URL('./fixtures/bases_reference_example.base', import.meta.url), 'utf8'));

  it('evaluates the table view', () => {
    const r = evaluateBase(def, 'My table', rows, { source, now: NOW });
    expect(r.errors).toEqual([]);
    expect(r.columns.map((c) => c.label)).toEqual(['Name', 'Extension', 'age', 'ppu', 'Price']);
    // Global filter: tag, or book + link to Textbook, or not (book | Required Reading).
    // View filter: status != "done" and (ppu > 5 or price > 2.1).
    const names = r.rows.map((x) => x.cells[0]);
    expect(names).toContain('Dune.md');
    expect(names).not.toContain('Textbook.md');
    const dune = r.rows.find((x) => x.cells[0] === 'Dune.md')!;
    expect(dune.cells.slice(1)).toEqual(['md', 40, '0.25', '10.00 dollars']);
    expect(r.groups!.map((g) => g.label)).toEqual(['200', '100', '40', '3', '1', 'None'].filter((l) => r.groups!.some((g) => g.label === l)));
    expect(r.summaries[3]?.name).toBe('Average');
    // ppu is a string (toFixed), so Average has no numbers to use.
    expect(r.summaries[3]?.value).toBeNull();
  });

  it('evaluates the kanban view groups in the listed order', () => {
    const r = evaluateBase(def, 'Projects', rows, { source, now: NOW });
    expect(r.view.type).toBe('kanban');
    expect(r.groups!.map((g) => g.label)).toEqual(['Planned', 'Done'].filter((l) => r.groups!.some((g) => g.label === l)));
  });
});
