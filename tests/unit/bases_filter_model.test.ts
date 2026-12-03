import { describe, expect, it } from 'vitest';
import { buildCondition, fromNode, mapAt, newNoteDefaults, parseCondition, toNode, type Cond } from '@/features/bases/engine/filterModel';

describe('filter conditions', () => {
  const cases: Cond[] = [
    { prop: 'note.status', op: '==', value: 'Done', kind: 'text' },
    { prop: 'note.price', op: '>', value: '2.1', kind: 'number' },
    { prop: 'note.due', op: '<=', value: '2024-01-02', kind: 'date' },
    { prop: 'note.ok', op: '==', value: 'true', kind: 'bool' },
    { prop: 'file.name', op: 'contains', value: 'a"b', kind: 'text' },
    { prop: 'note.tags', op: '!contains', value: 'x', kind: 'text' },
    { prop: 'note.my prop', op: 'startsWith', value: 'a', kind: 'text' },
    { prop: 'formula.ppu', op: '>=', value: '5', kind: 'number' },
    { prop: 'file.ext', op: 'isEmpty', value: '', kind: 'text' },
    { prop: 'note.a', op: '!isEmpty', value: '', kind: 'text' },
    { prop: '', op: 'hasTag', value: 'book', kind: 'text' },
    { prop: '', op: '!inFolder', value: 'Notes/Sub', kind: 'text' },
  ];
  it.each(cases)('round-trips %o', (c) => {
    const expr = buildCondition(c);
    expect(parseCondition(expr)).toEqual(c);
  });
  it('writes bare names for plain identifiers', () => {
    expect(buildCondition(cases[0])).toBe('status == "Done"');
    expect(buildCondition(cases[6])).toBe('note["my prop"].startsWith("a")');
    expect(buildCondition({ prop: 'note.file', op: '==', value: 'x', kind: 'text' })).toBe('note["file"] == "x"');
  });
  it('reads the reference statements', () => {
    expect(parseCondition('status != "done"')).toMatchObject({ prop: 'note.status', op: '!=', value: 'done' });
    expect(parseCondition('price > 2.1')).toMatchObject({ prop: 'note.price', op: '>', kind: 'number' });
    expect(parseCondition('file.hasTag("x")')).toMatchObject({ op: 'hasTag', value: 'x' });
    expect(parseCondition('file.inFolder("Required Reading")')).toMatchObject({ op: 'inFolder' });
  });
  it('leaves other expressions raw', () => {
    for (const e of ['formula.ppu > 5 && a', 'price > cost', 'if(a, b)', '!a.startsWith("x")', 'a.contains(b)']) expect(parseCondition(e), e).toBeNull();
  });
});

describe('filter tree', () => {
  const f = { and: ['a == 1', { or: ['b == 2', 'c == 3'] }] };
  it('converts both ways', () => {
    expect(fromNode(toNode(f))).toEqual(f);
    expect(toNode('x == 1')).toEqual({ type: 'group', op: 'and', items: [{ type: 'expr', expr: 'x == 1' }] });
    expect(toNode(undefined)).toEqual({ type: 'group', op: 'and', items: [] });
    expect(fromNode(toNode(undefined))).toBeUndefined();
  });
  it('edits nodes by path', () => {
    const n = toNode(f);
    const edited = mapAt(n, [1, 0], () => ({ type: 'expr', expr: 'z == 9' }));
    expect(fromNode(edited)).toEqual({ and: ['a == 1', { or: ['z == 9', 'c == 3'] }] });
    expect(fromNode(mapAt(n, [1, 1], () => null))).toEqual({ and: ['a == 1', { or: ['b == 2'] }] });
    expect(fromNode(mapAt(n, [], (x) => ({ ...x, op: 'or' } as typeof x)))).toMatchObject({ or: expect.any(Array) });
  });
  it('drops blank expressions', () => {
    expect(fromNode({ type: 'group', op: 'and', items: [{ type: 'expr', expr: ' ' }, { type: 'expr', expr: 'a' }] })).toEqual({ and: ['a'] });
  });
});

describe('newNoteDefaults', () => {
  it('collects equality conditions that every row must satisfy', () => {
    const d = newNoteDefaults([
      { and: ['file.inFolder("Books")', 'status == "Reading"', 'rating == 3', 'file.hasTag("#book")', { or: ['x == 1', 'y == 2'] }, { not: ['z == 3'] }] },
      'done == true',
    ]);
    expect(d).toEqual({ folder: 'Books', tags: ['book'], props: { status: 'Reading', rating: 3, done: true } });
  });
  it('is empty without filters', () => {
    expect(newNoteDefaults([undefined])).toEqual({ tags: [], props: {} });
  });
});
