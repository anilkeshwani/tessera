import { describe, expect, it } from 'vitest';
import type { SearchResult } from '@/core/search/types';
import {
  applyHint, buildRows, currentToken, hintsFor, pushHistory, resultsToText, rowAt, rowOffsets, totalMatches, trimAroundHit,
} from '@/features/panes/search/searchLogic';

const results: SearchResult[] = [
  { path: 'a.md', score: 1, nameMatch: false, matches: [{ line: 0, start: 0, end: 3, text: 'foo bar', offset: 0 }, { line: 2, start: 4, end: 7, text: 'the foo', offset: 20 }] },
  { path: 'b/c.md', score: 1, nameMatch: true, matches: [] },
];

describe('operator hints', () => {
  it('finds the token under the caret', () => {
    expect(currentToken('foo tag', 7)).toEqual({ start: 4, end: 7, text: 'tag' });
    expect(currentToken('(pa', 3).text).toBe('pa');
  });

  it('suggests operators by prefix and not after a colon', () => {
    expect(hintsFor('ta', 2).map((h) => h.token)).toEqual(['tag:', 'task:', 'task-todo:', 'task-done:']);
    expect(hintsFor('tag:x', 5)).toEqual([]);
    expect(hintsFor('foo ', 4).length).toBeGreaterThan(5);
    expect(hintsFor('path:', 5)).toEqual([]);
    expect(hintsFor('-pa', 3).map((h) => h.token)).toEqual(['path:']);
  });

  it('applies a hint and places the caret inside pairs', () => {
    const tag = hintsFor('x ta', 4).find((h) => h.token === 'tag:')!;
    expect(applyHint('x ta', 4, tag)).toEqual({ query: 'x tag:#', caret: 7 });
    const line = hintsFor('li', 2)[0];
    expect(applyHint('li', 2, line)).toEqual({ query: 'line:()', caret: 6 });
    expect(applyHint('-li', 3, line).query).toBe('-line:()');
  });
});

describe('history', () => {
  it('dedupes, moves to front and caps', () => {
    expect(pushHistory(['a', 'b'], 'b')).toEqual(['b', 'a']);
    expect(pushHistory(['a'], '  ')).toEqual(['a']);
    expect(pushHistory(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
});

describe('rows and text', () => {
  it('flattens with collapse', () => {
    expect(buildRows(results, new Set(), false).map((r) => r.kind)).toEqual(['file', 'match', 'match', 'file']);
    expect(buildRows(results, new Set(['a.md']), false).map((r) => r.kind)).toEqual(['file', 'file']);
    expect(buildRows(results, new Set(), true).map((r) => r.kind)).toEqual(['file', 'file']);
    expect(buildRows(results, new Set(['a.md']), true).map((r) => r.kind)).toEqual(['file', 'match', 'match', 'file']);
  });

  it('counts and exports', () => {
    expect(totalMatches(results)).toBe(2);
    expect(resultsToText(results)).toBe('## a\n- foo bar\n- the foo\n\n## b/c');
  });

  it('trims lines around the hit', () => {
    const t = trimAroundHit(`${'x'.repeat(50)}HIT tail`, 50, 53, 10);
    expect(t.text.slice(t.start, t.end)).toBe('HIT');
    expect(trimAroundHit('short HIT', 6, 9)).toEqual({ text: 'short HIT', start: 6, end: 9 });
  });
});

describe('variable row offsets', () => {
  it('computes offsets and finds rows', () => {
    const off = rowOffsets([10, 20, 30]);
    expect(off).toEqual([0, 10, 30, 60]);
    expect(rowAt(off, 0)).toBe(0);
    expect(rowAt(off, 9)).toBe(0);
    expect(rowAt(off, 10)).toBe(1);
    expect(rowAt(off, 59)).toBe(2);
    expect(rowAt(off, 1000)).toBe(2);
    expect(rowAt([0], 5)).toBe(0);
  });
});
