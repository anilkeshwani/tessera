import { describe, expect, it } from 'vitest';
import { coerceValue, inferType, isNestedValue, parseYamlObject, typeIcon } from '@/editor/properties/propertyTypes';

describe('inferType', () => {
  it('maps default property names', () => {
    expect(inferType('tags', null)).toBe('tags');
    expect(inferType('Aliases', [])).toBe('aliases');
    expect(inferType('cssclasses', null)).toBe('multitext');
  });
  it('lets the known vault type win', () => {
    expect(inferType('year', 1977, 'text')).toBe('text');
    expect(inferType('tags', [], 'multitext')).toBe('multitext');
  });
  it('infers from the value shape', () => {
    expect(inferType('a', ['x'])).toBe('multitext');
    expect(inferType('a', true)).toBe('checkbox');
    expect(inferType('a', 3.5)).toBe('number');
    expect(inferType('a', '2020-08-21')).toBe('date');
    expect(inferType('a', '2020-08-21T10:30:00')).toBe('datetime');
    expect(inferType('a', '2020-13-40')).toBe('text');
    expect(inferType('a', 'hello')).toBe('text');
    expect(inferType('a', null)).toBe('text');
  });
});

describe('coerceValue', () => {
  it('converts between list and text', () => {
    expect(coerceValue(['a', 'b'], 'text')).toBe('a, b');
    expect(coerceValue('a, b ,, c', 'multitext')).toEqual(['a', 'b', 'c']);
    expect(coerceValue('', 'multitext')).toEqual([]);
    expect(coerceValue('solo', 'aliases')).toEqual(['solo']);
  });
  it('strips # from tags', () => {
    expect(coerceValue(['#a', 'b c'], 'tags')).toEqual(['a', 'b-c']);
  });
  it('parses numbers', () => {
    expect(coerceValue('3.14', 'number')).toBe(3.14);
    expect(coerceValue(' 12 ', 'number')).toBe(12);
    expect(coerceValue('abc', 'number')).toBeNull();
    expect(coerceValue('', 'number')).toBeNull();
    expect(coerceValue(7, 'number')).toBe(7);
  });
  it('converts checkboxes', () => {
    expect(coerceValue('true', 'checkbox')).toBe(true);
    expect(coerceValue('False', 'checkbox')).toBe(false);
    expect(coerceValue(null, 'checkbox')).toBe(false);
    expect(coerceValue(true, 'text')).toBe('true');
  });
  it('normalizes dates', () => {
    expect(coerceValue('2020-08-21T10:30:00', 'date')).toBe('2020-08-21');
    expect(coerceValue('2020-08-21', 'datetime')).toBe('2020-08-21T00:00');
    expect(coerceValue('2020-08-21 10:30:15', 'datetime')).toBe('2020-08-21T10:30');
    expect(coerceValue('not a date', 'date')).toBeNull();
    expect(coerceValue('2021-02-30', 'date')).toBeNull();
  });
});

describe('parseYamlObject', () => {
  it('parses a mapping and keeps key order', () => {
    const r = parseYamlObject('title: A\ntags:\n  - x\nyear: 1977\n');
    expect(r.error).toBeNull();
    expect(Object.keys(r.data!)).toEqual(['title', 'tags', 'year']);
    expect(r.data!.year).toBe(1977);
  });
  it('treats empty text as an empty object', () => {
    expect(parseYamlObject('  \n')).toEqual({ data: {}, error: null });
  });
  it('reports non-mappings and syntax errors', () => {
    expect(parseYamlObject('- a\n- b').data).toBeNull();
    expect(parseYamlObject('just text').error).toBeTruthy();
    expect(parseYamlObject('a: [1, 2').data).toBeNull();
  });
  it('keeps nested objects so the UI can flag them', () => {
    const r = parseYamlObject('a:\n  b: 1\nc: 2\nd:\n  - x: 1\n');
    expect(isNestedValue(r.data!.a)).toBe(true);
    expect(isNestedValue(r.data!.c)).toBe(false);
    expect(isNestedValue(r.data!.d)).toBe(true);
    expect(isNestedValue(['a', 'b'])).toBe(false);
  });
});

describe('typeIcon', () => {
  it('returns the lucide names', () => {
    expect(typeIcon('text')).toBe('text');
    expect(typeIcon('multitext')).toBe('list');
    expect(typeIcon('number')).toBe('binary');
    expect(typeIcon('checkbox')).toBe('square-check');
    expect(typeIcon('date')).toBe('calendar');
    expect(typeIcon('datetime')).toBe('clock');
    expect(typeIcon('tags')).toBe('tags');
    expect(typeIcon('aliases')).toBe('forward');
  });
});
