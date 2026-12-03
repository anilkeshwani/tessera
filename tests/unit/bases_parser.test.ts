import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyBase, newBaseText, parseBase, serializeBase } from '@/features/bases/engine';
import { parseExpression } from '@/features/bases/engine/parser';

const EXAMPLE = readFileSync(new URL('./fixtures/bases_reference_example.base', import.meta.url), 'utf8');

describe('parseBase', () => {
  it('parses the full reference example', () => {
    const def = parseBase(EXAMPLE);
    expect(def.errors).toEqual([]);
    expect(def.filters).toEqual({
      or: ['file.hasTag("tag")', { and: ['file.hasTag("book")', 'file.hasLink("Textbook")'] }, { not: ['file.hasTag("book")', 'file.inFolder("Required Reading")'] }],
    });
    expect(def.formulas.ppu).toBe('(price / age).toFixed(2)');
    expect(def.properties['formula.formatted_price'].displayName).toBe('Price');
    expect(def.summaries.customAverage).toBe('values.mean().round(3)');
    expect(def.views).toHaveLength(2);
    expect(def.views[0]).toMatchObject({ type: 'table', name: 'My table', limit: 10, groupBy: { property: 'note.age', direction: 'DESC' } });
    expect(def.views[0].order).toHaveLength(5);
    expect(def.views[0].summaries).toEqual({ 'formula.ppu': 'Average' });
    expect(def.views[1].groupOrder).toEqual(['Planned', 'In progress', 'Done']);
  });

  it('round-trips the example, with and without the previous text', () => {
    const def = parseBase(EXAMPLE);
    const fresh = parseBase(serializeBase(def));
    expect(fresh).toEqual(def);
    const patched = serializeBase(def, EXAMPLE);
    expect(patched).toBe(EXAMPLE);
    expect(parseBase(patched)).toEqual(def);
  });

  it('keeps comments and untouched keys when one view changes', () => {
    const text = '# my base\nviews:\n  - type: table # main\n    name: A\n    order:\n      - file.name\n  - type: list\n    name: B\n';
    const def = parseBase(text);
    def.views[0].limit = 5;
    const out = serializeBase(def, text);
    expect(out).toContain('# my base');
    expect(out).toContain('# main');
    expect(parseBase(out).views[0].limit).toBe(5);
    expect(parseBase(out).views[1].name).toBe('B');
  });

  it('preserves unknown top-level and view keys', () => {
    const text = 'custom: {a: 1}\nviews:\n  - type: cards\n    name: C\n    cardSize: 200\n    image: note.cover\n';
    const def = parseBase(text);
    expect(def.extra).toEqual({ custom: { a: 1 } });
    expect(def.views[0].cardSize).toBe(200);
    const out = parseBase(serializeBase(def));
    expect(out.extra).toEqual({ custom: { a: 1 } });
    expect(out.views[0]).toMatchObject({ cardSize: 200, image: 'note.cover' });
    def.views[0].name = 'D';
    expect(parseBase(serializeBase(def, text)).views[0]).toMatchObject({ name: 'D', cardSize: 200 });
  });

  it('removes keys that were deleted', () => {
    const def = parseBase('filters: a == 1\nviews:\n  - type: table\n    name: A\n    limit: 3\n');
    delete def.filters;
    delete def.views[0].limit;
    const out = parseBase(serializeBase(def, 'filters: a == 1\nviews:\n  - type: table\n    name: A\n    limit: 3\n'));
    expect(out.filters).toBeUndefined();
    expect(out.views[0].limit).toBeUndefined();
  });

  it('is tolerant of broken input', () => {
    expect(parseBase('').views).toEqual([]);
    expect(parseBase('::: not yaml: [').errors[0]).toMatch(/Invalid YAML/);
    expect(parseBase('- a\n- b').errors[0]).toMatch(/mapping/);
    const d = parseBase('views: nope\nformulas: 3\nfilters:\n  and: x\n');
    expect(d.errors.length).toBe(3);
    const d2 = parseBase('filters:\n  and:\n    - a\n  or:\n    - b\n');
    expect(d2.errors[0]).toMatch(/exactly one/);
    const d3 = parseBase('views:\n  - 5\n  - type: table\n    limit: -3\n    groupBy: 4\n');
    expect(d3.views).toHaveLength(1);
    expect(d3.errors.length).toBe(3);
  });

  it('normalizes view defaults and sort', () => {
    const d = parseBase('views:\n  - name: X\n    sort:\n      - property: file.mtime\n        direction: desc\n');
    expect(d.views[0].type).toBe('table');
    expect(d.views[0].sort).toEqual([{ property: 'file.mtime', direction: 'DESC' }]);
  });

  it('creates a new base text that parses', () => {
    const d = parseBase(newBaseText());
    expect(d.errors).toEqual([]);
    expect(d.views[0].order).toEqual(['file.name']);
    expect(emptyBase().views).toEqual([]);
  });
});

describe('parseExpression', () => {
  it('respects precedence', () => {
    expect(parseExpression('1 + 2 * 3')).toMatchObject({ t: 'bin', op: '+', r: { t: 'bin', op: '*' } });
    expect(parseExpression('a || b && c')).toMatchObject({ op: '||', r: { op: '&&' } });
    expect(parseExpression('!a == b')).toMatchObject({ op: '==', l: { t: 'unary' } });
  });
  it('parses literals, members, calls and indexes', () => {
    expect(parseExpression('[1, "a", true]')).toMatchObject({ t: 'list' });
    expect(parseExpression('{"a": 1, b: 2}')).toMatchObject({ t: 'obj' });
    expect(parseExpression('note["x y"].z(1)')).toMatchObject({ t: 'call', callee: { t: 'member', obj: { t: 'index' } } });
    expect(parseExpression('x[0]')).toMatchObject({ t: 'index' });
    expect(parseExpression("'it\\'s'")).toEqual({ t: 'str', v: "it's" });
    expect(parseExpression('1.5.toFixed(1)')).toMatchObject({ t: 'call' });
  });
  it('tells regex literals from division', () => {
    expect(parseExpression('/ab+c/gi')).toEqual({ t: 'regex', src: 'ab+c', flags: 'gi' });
    expect(parseExpression('a / b / c')).toMatchObject({ t: 'bin', op: '/' });
    expect(parseExpression('s.replace(/a\\/b/g, "x")')).toMatchObject({ t: 'call' });
  });
  it('reports syntax errors', () => {
    for (const bad of ['1 +', '(1', 'a.', '"abc', 'a b', '@', '/(/', '{1}']) expect(() => parseExpression(bad), bad).toThrow();
  });
});
