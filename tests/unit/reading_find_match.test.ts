import { describe, expect, it } from 'vitest';
import {
  bodyStartLine, countLabel, findMatches, firstAtOrAfter, foldForFind, foldQuery, lineAt, lineStarts, MAX_MATCHES, step,
} from '@/editor/view/readingFindMatch';

const find = (text: string, q: string, cs = false) =>
  findMatches(foldForFind(text, cs), foldQuery(q, cs)).map((m) => text.slice(m.from, m.to));

describe('reading find matching', () => {
  it('ignores case unless asked', () => {
    expect(find('Apple apple APPLE', 'apple')).toEqual(['Apple', 'apple', 'APPLE']);
    expect(find('Apple apple APPLE', 'apple', true)).toEqual(['apple']);
  });

  it('ignores accents both ways and maps offsets back to the original text', () => {
    expect(find('Café cafe CAFÉ', 'cafe')).toEqual(['Café', 'cafe', 'CAFÉ']);
    expect(find('cafe', 'café')).toEqual(['cafe']);
    // ß folds to two letters and a combining mark is dropped, so the offsets shift.
    const text = 'Die Straße und Café und Strasse';
    expect(find(text, 'strasse')).toEqual(['Straße', 'Strasse']);
    expect(find(text, 'café')).toEqual(['Café']);
    expect(find(text, 'und')).toEqual(['und', 'und']);
  });

  it('finds non-overlapping matches and nothing for an empty query', () => {
    expect(find('aaaa', 'aa')).toEqual(['aa', 'aa']);
    expect(find('abc', '')).toEqual([]);
    expect(find('abc', 'x')).toEqual([]);
  });

  it('stops at the match cap', () => {
    const text = 'x '.repeat(MAX_MATCHES + 50);
    expect(findMatches(foldForFind(text, false), 'x')).toHaveLength(MAX_MATCHES);
    expect(countLabel('x', 0, MAX_MATCHES)).toBe(`1 of ${MAX_MATCHES}+`);
  });

  it('maps offsets to zero-based lines', () => {
    const text = 'one\ntwo\n\nfour';
    const starts = lineStarts(text);
    expect(starts).toEqual([0, 4, 8, 9]);
    expect([0, 3, 4, 8, 9, 12].map((p) => lineAt(starts, p))).toEqual([0, 0, 1, 2, 3, 3]);
    const lines = findMatches(foldForFind(text, false), 'o').map((m) => lineAt(starts, m.from));
    expect(lines).toEqual([0, 1, 3]);
    expect(firstAtOrAfter(lines, 2)).toBe(2);
    expect(firstAtOrAfter(lines, 4)).toBe(3);
  });

  it('steps with wrap-around', () => {
    expect(step(0, 3, 1)).toBe(1);
    expect(step(2, 3, 1)).toBe(0);
    expect(step(0, 3, -1)).toBe(2);
    expect(step(-1, 3, 1)).toBe(0);
    expect(step(-1, 3, -1)).toBe(2);
    expect(step(0, 0, 1)).toBe(-1);
  });

  it('labels the count like the editor find panel', () => {
    expect(countLabel('', -1, 0)).toBe('');
    expect(countLabel('q', -1, 0)).toBe('No results');
    expect(countLabel('q', 2, 12)).toBe('3 of 12');
  });

  it('finds where the body starts after frontmatter', () => {
    expect(bodyStartLine('---\ntitle: x\n---\nbody')).toBe(3);
    expect(bodyStartLine('body\n---')).toBe(0);
    expect(bodyStartLine('---\nunclosed')).toBe(0);
  });
});
