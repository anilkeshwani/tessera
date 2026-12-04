import { describe, expect, it } from 'vitest';
import { createRows, evaluateBase, parseBase, toStr } from '@/features/bases/engine';
import { getProp, setProp } from '@/features/bases/values';
import { makeSource, type TestNote } from './bases_testkit';

const notes: TestNote[] = [
  { path: 'A.md', fm: { author: { name: 'Ada', born: 1815 }, meta: { review: { status: 'open' } }, items: [{ title: 'One' }] } },
  { path: 'B.md', fm: { author: { name: 'Grace', born: 1906 }, meta: { review: { status: 'done' } }, items: [{ title: 'Two' }, { title: 'Three' }] } },
  { path: 'C.md', fm: { author: 'plain text', 'a.b': 'literal', a: { b: 'nested' } } },
];
const source = makeSource(notes, { 'author.born': 'number' });
const rows = createRows(source);
const run = (yaml: string) => {
  const def = parseBase(yaml);
  expect(def.errors).toEqual([]);
  return evaluateBase(def, 0, rows, { source });
};

describe('nested properties in databases', () => {
  it('shows nested paths as columns, including list items', () => {
    const r = run('views:\n  - type: table\n    name: T\n    order: [file.name, note.author.name, note.meta.review.status, note.items.0.title]');
    expect(r.rows.map((x) => x.cells.map((c) => (c === null ? null : toStr(c))))).toEqual([
      ['A.md', 'Ada', 'open', 'One'],
      ['B.md', 'Grace', 'done', 'Two'],
      ['C.md', null, null, null],
    ]);
  });

  it('filters, sorts and groups by nested paths', () => {
    const r = run('views:\n  - type: table\n    name: T\n    filters: \'author.born > 1800\'\n    sort:\n      - property: note.author.born\n        direction: DESC\n    groupBy:\n      property: note.meta.review.status\n      direction: ASC');
    expect(r.rows.map((x) => x.path)).toEqual(['B.md', 'A.md']);
    expect(r.groups!.map((g) => g.label)).toEqual(['done', 'open']);
  });

  it('lets formulas read nested values with the dot syntax', () => {
    const r = run('formulas:\n  who: \'note.author.name + " (" + author.born + ")"\'\nviews:\n  - type: table\n    name: T\n    filters: \'file.name != "C.md"\'\n    order: [formula.who]');
    expect(r.rows.map((x) => toStr(x.cells[0]))).toEqual(['Ada (1815)', 'Grace (1906)']);
  });

  it('prefers a literal dotted key over a nested path', () => {
    const r = run('views:\n  - type: table\n    name: T\n    filters: \'file.name == "C.md"\'\n    order: [note.a.b]');
    expect(toStr(r.rows[0].cells[0])).toBe('literal');
  });

  it('reads and writes nested values for inline editing', () => {
    const fm: Record<string, any> = { author: { name: 'Ada' }, 'x.y': 1 };
    expect(getProp(fm, 'author.name')).toBe('Ada');
    setProp(fm, 'author.name', 'Grace');
    setProp(fm, 'author.role', 'lead');
    setProp(fm, 'x.y', 2);
    setProp(fm, 'new.key', true);
    expect(fm).toEqual({ author: { name: 'Grace', role: 'lead' }, 'x.y': 2, new: { key: true } });
    setProp(fm, 'author.role', undefined);
    expect(fm.author).toEqual({ name: 'Grace' });
  });
});
