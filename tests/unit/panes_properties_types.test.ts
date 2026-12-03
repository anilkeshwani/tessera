import { describe, expect, it } from 'vitest';
import {
  coerceValue, emptyValue, inferType, parseTypeOverrides, renameFrontmatterKey, resolveType, serializeTypeOverrides,
} from '@/features/panes/properties/typeLogic';

describe('inferType', () => {
  it('uses default names, then value shape', () => {
    expect(inferType('Tags', [])).toBe('tags');
    expect(inferType('aliases', 'x')).toBe('aliases');
    expect(inferType('x', ['a'])).toBe('multitext');
    expect(inferType('x', true)).toBe('checkbox');
    expect(inferType('x', 3)).toBe('number');
    expect(inferType('x', '2020-08-21')).toBe('date');
    expect(inferType('x', '2020-08-21T10:30:00')).toBe('datetime');
    expect(inferType('x', '2020-13-45')).toBe('text');
    expect(inferType('x', 'hello')).toBe('text');
  });
});

describe('type overrides file', () => {
  it('reads leniently and keeps unknown keys on write', () => {
    const o = parseTypeOverrides(JSON.stringify({ types: { Year: 'number', odd: 'future-type' }, other: { a: 1 } }));
    expect(o.types).toEqual({ year: 'number', odd: 'future-type' });
    const back = JSON.parse(serializeTypeOverrides(o));
    expect(back.other).toEqual({ a: 1 });
    expect(back.types.odd).toBe('future-type');
  });

  it('survives garbage', () => {
    expect(parseTypeOverrides('nope').types).toEqual({});
    expect(parseTypeOverrides(null).types).toEqual({});
    expect(parseTypeOverrides('{"types": 5}').types).toEqual({});
  });

  it('resolves override over index over shape', () => {
    expect(resolveType('Year', 'abc', { year: 'number' }, 'text')).toBe('number');
    expect(resolveType('year', 'abc', {}, 'date')).toBe('date');
    expect(resolveType('year', 1, {})).toBe('number');
    expect(resolveType('tags', 'x', { tags: 'text' })).toBe('text');
    expect(resolveType('x', 'a', { x: 'bogus' })).toBe('text');
  });
});

describe('coerceValue', () => {
  it('converts between scalar and list', () => {
    expect(coerceValue('a, b ,', 'multitext')).toEqual(['a', 'b']);
    expect(coerceValue(['a', 'b'], 'text')).toBe('a, b');
    expect(coerceValue(['#x y', 'z'], 'tags')).toEqual(['x-y', 'z']);
    expect(coerceValue('', 'aliases')).toEqual([]);
  });

  it('converts numbers, checkboxes and dates', () => {
    expect(coerceValue('3.5', 'number')).toBe(3.5);
    expect(coerceValue('abc', 'number')).toBeNull();
    expect(coerceValue('', 'number')).toBeNull();
    expect(coerceValue('true', 'checkbox')).toBe(true);
    expect(coerceValue('no', 'checkbox')).toBe(false);
    expect(coerceValue('2020-08-21T10:30', 'date')).toBe('2020-08-21');
    expect(coerceValue('2020-08-21', 'datetime')).toBe('2020-08-21T00:00');
    expect(coerceValue('junk', 'date')).toBe('');
    expect(coerceValue(5, 'text')).toBe('5');
  });

  it('gives empty values per type', () => {
    expect(emptyValue('multitext')).toEqual([]);
    expect(emptyValue('checkbox')).toBe(false);
    expect(emptyValue('text')).toBe('');
  });
});

describe('renameFrontmatterKey', () => {
  it('renames in place, case-insensitively, keeping the body', () => {
    const r = renameFrontmatterKey('---\nA: 1\nStatus: x\nZ: 2\n---\nbody\n', 'status', 'state');
    expect(r.renamed).toBe(true);
    expect(r.text).toBe('---\nA: 1\nstate: x\nZ: 2\n---\nbody\n');
  });

  it('refuses collisions and missing keys', () => {
    const t = '---\na: 1\nb: 2\n---\n';
    expect(renameFrontmatterKey(t, 'a', 'B')).toEqual({ text: t, renamed: false });
    expect(renameFrontmatterKey(t, 'zz', 'y').renamed).toBe(false);
    expect(renameFrontmatterKey('no frontmatter', 'a', 'b').renamed).toBe(false);
  });
});
