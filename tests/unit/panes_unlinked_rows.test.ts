// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { flattenUnlinked, unlinkedRowHeight, wordsQuery, type UnlinkedFile } from '@/features/panes/backlinks/unlinked';

const mention = (start: number) => ({ start, end: start + 3, line: 0, matched: 'abc', name: 'abc' });
const file = (path: string, n: number): UnlinkedFile => ({ path, mentions: Array.from({ length: n }, (_, i) => mention(i * 10)) });

describe('unlinked mentions list rows', () => {
  test('flattens files into a heading row followed by one row per mention', () => {
    const rows = flattenUnlinked([file('a.md', 2), file('b.md', 1)]);
    expect(rows.map((r) => r.kind)).toEqual(['file', 'ref', 'ref', 'file', 'ref']);
    expect(rows.filter((r) => r.kind === 'ref').map((r) => (r.kind === 'ref' ? r.last : null))).toEqual([false, true, true]);
  });

  test('reuses row objects across a rebuild so the list keeps their DOM', () => {
    const files = [file('a.md', 2)];
    const cache = new WeakMap<object, never>();
    const first = flattenUnlinked(files, cache as never);
    const second = flattenUnlinked(files, cache as never);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  test('a row gets a new object when its mention stops being the last one', () => {
    const a = file('a.md', 2);
    const cache = new WeakMap<object, never>();
    const first = flattenUnlinked([a], cache as never);
    const shorter = { ...a, mentions: [a.mentions[1]] };
    const second = flattenUnlinked([shorter], cache as never);
    expect(first[2]).not.toBe(second[1]);
    expect(second[1].kind === 'ref' && second[1].last).toBe(true);
  });

  test('heights add room for context lines and the gap after a file', () => {
    const [head, first, last] = flattenUnlinked([file('a.md', 2)]);
    expect([head, first, last].map((r) => unlinkedRowHeight(r, false, false))).toEqual([26, 44, 50]);
    expect([head, first, last].map((r) => unlinkedRowHeight(r, false, true))).toEqual([26, 78, 84]);
    expect(unlinkedRowHeight(head, true, false)).toBe(40);
  });
});

describe('unlinked candidate query', () => {
  test('builds accent-insensitive word queries and quotes only risky words', () => {
    expect(wordsQuery(['Résumé'])).toBe('(Résumé)');
    expect(wordsQuery(['Project Atlas', 'Atlas'])).toBe('(Project Atlas) OR (Atlas)');
    expect(wordsQuery(['C++', 'Rock OR Roll'])).toBe('("C++") OR (Rock "OR" Roll)');
  });
});
