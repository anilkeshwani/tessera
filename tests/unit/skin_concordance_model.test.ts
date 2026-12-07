import { describe, expect, it } from 'vitest';
import { concordanceRow, concordanceRows } from '@/features/skin/panes/concordanceModel';

let calibrationLines = 0;

/**
 * 200 ms on a developer laptop, scaled up when one linear pass over the same text runs slow,
 * as it does on shared CI runners. A quadratic regression still exceeds the budget by orders of magnitude.
 */
function budgetMs(text: string): number {
  let best = Infinity;
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) calibrationLines++;
    best = Math.min(best, performance.now() - started);
  }
  return Math.max(200, best * 40);
}

describe('concordanceRow', () => {
  it('splits ASCII context and preserves the supplied line number', () => {
    expect(concordanceRow('the quick fox jumps', 4, 9, 7)).toEqual({
      left: 'the ', match: 'quick', right: ' fox jumps', line: 7,
    });
  });

  it('handles matches at either end and empty text', () => {
    expect(concordanceRow('fox jumps', 0, 3, 1)).toEqual({ left: '', match: 'fox', right: ' jumps', line: 1 });
    expect(concordanceRow('quick fox', 6, 9, 1)).toEqual({ left: 'quick ', match: 'fox', right: '', line: 1 });
    expect(concordanceRow('', 0, 3, 1)).toEqual({ left: '', match: '', right: '', line: 1 });
  });

  it('collapses whitespace in every part', () => {
    expect(concordanceRow('a\t  b\t c   d', 4, 8, 1)).toEqual({
      left: 'a ', match: 'b c', right: ' d', line: 1,
    });
  });

  it.each(['# ', '###### ', '- ', '* ', '+ ', '12. ', '3) ', '  - '])('strips the leading marker %j', (marker) => {
    expect(concordanceRow(`${marker}before hit`, marker.length + 7, marker.length + 10, 1).left).toBe('before ');
  });

  it('preserves markers containing a match and literal punctuation', () => {
    expect(concordanceRow('### title', 1, 2, 1)).toEqual({ left: '#', match: '#', right: '# title', line: 1 });
    expect(concordanceRow('#hashtag hit', 9, 12, 1).left).toBe('#hashtag ');
    expect(concordanceRow('####### hit', 8, 11, 1).left).toBe('####### ');
    expect(concordanceRow('hit # title', 0, 3, 1).right).toBe(' # title');
  });

  it('trims the far ends on word boundaries when possible', () => {
    expect(concordanceRow('alpha bravo charlie HIT delta echo foxtrot', 20, 23, 1, { maxSide: 12 })).toEqual({
      left: 'charlie ', match: 'HIT', right: ' delta echo ', line: 1,
    });
    expect(concordanceRow('abcdefghijXklmnopqrst', 10, 11, 1, { maxSide: 4 })).toEqual({
      left: 'ghij', match: 'X', right: 'klmn', line: 1,
    });
  });

  it.each(['😀', 'e\u0301', '👩🏽‍💻', '🇺🇸', 'क्‍ष'])('keeps the grapheme %s intact beside and inside matches', (cluster) => {
    const text = `a${cluster}X${cluster}b`;
    const start = 1 + cluster.length;
    expect(concordanceRow(text, start, start + 1, 1, { maxSide: cluster.length })).toEqual({
      left: cluster, match: 'X', right: cluster, line: 1,
    });
    expect(concordanceRow(text, start, start + 1, 1, { maxSide: cluster.length - 1 })).toEqual({
      left: '', match: 'X', right: '', line: 1,
    });
    expect(concordanceRow(text, 2, cluster.length + 1, 1).match).toBe(cluster);
    expect(concordanceRow(text, 1, 2, 1).match).toBe(cluster);
  });

  it('clips CJK context without requiring spaces', () => {
    expect(concordanceRow('一二三四検索五六七八', 4, 6, 3, { maxSide: 2 })).toEqual({
      left: '三四', match: '検索', right: '五六', line: 3,
    });
  });

  it('limits very long unbroken lines to 60 units on each side by default', () => {
    const text = `${'a'.repeat(500_000)}hit${'b'.repeat(500_000)}`;
    expect(concordanceRow(text, 500_000, 500_003, 1)).toEqual({
      left: 'a'.repeat(60), match: 'hit', right: 'b'.repeat(60), line: 1,
    });
  });

  it('clamps offsets and preserves empty or reversed ranges', () => {
    expect(concordanceRow('abc', -10, 100, 1).match).toBe('abc');
    expect(concordanceRow('abc', 100, 101, 1)).toEqual({ left: 'abc', match: '', right: '', line: 1 });
    expect(concordanceRow('abc', 2, 1, 1)).toEqual({ left: 'ab', match: '', right: 'c', line: 1 });
    expect(concordanceRow('abc', NaN, Infinity, 1).match).toBe('abc');
    expect(concordanceRow('abc', 1.9, 2.9, 1).match).toBe('b');
    expect(concordanceRow('a😀b', 2, 2, 1)).toEqual({ left: 'a', match: '', right: '😀b', line: 1 });
  });

  it('accepts zero, negative, fractional and nonfinite context limits', () => {
    for (const maxSide of [0, -1]) {
      expect(concordanceRow('abc', 1, 2, 1, { maxSide })).toEqual({ left: '', match: 'b', right: '', line: 1 });
    }
    expect(concordanceRow('abc', 1, 2, 1, { maxSide: 1.9 }).left).toBe('a');
    expect(concordanceRow('abc', 1, 2, 1, { maxSide: NaN }).right).toBe('c');
    expect(concordanceRow('abc', 1, 2, 1, { maxSide: Infinity }).left).toBe('a');
  });

  it('keeps Unicode runs intact without Intl.Segmenter', () => {
    const original = Intl.Segmenter;
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, writable: true, value: undefined });
    try {
      for (const cluster of ['😀', 'e\u0301', '👩🏽‍💻', '🇺🇸', 'क्‍ष']) {
        const text = `aa ${cluster} bb`;
        const row = concordanceRow(text, 4, 5, 1);
        expect(row.left + row.match + row.right).toBe(text);
        expect(row.match).toContain(cluster);
        const trimmed = concordanceRow(`${cluster}ab${cluster}`, cluster.length, cluster.length + 2, 1, { maxSide: 1 });
        expect(trimmed.left).toBe('');
        expect(trimmed.right).toBe('');
      }
    } finally {
      Object.defineProperty(Intl, 'Segmenter', { configurable: true, writable: true, value: original });
    }
  });
});

describe('concordanceRows', () => {
  it('keeps unsorted matches and multiple matches on one line in input order', () => {
    const text = 'first\nfox fox\nlast';
    expect(concordanceRows(text, [{ start: 10, end: 13 }, { start: 0, end: 5 }, { start: 6, end: 9 }])).toEqual([
      { left: 'fox ', match: 'fox', right: '', line: 2 },
      { left: '', match: 'first', right: '', line: 1 },
      { left: '', match: 'fox', right: ' fox', line: 2 },
    ]);
  });

  it('cuts spanning matches at LF, CRLF and CR line endings', () => {
    for (const ending of ['\n', '\r\n', '\r']) {
      const text = `one${ending}two${ending}`;
      expect(concordanceRows(text, [{ start: 1, end: text.length }])[0]).toEqual({ left: 'o', match: 'ne', right: '', line: 1 });
      expect(concordanceRows(text, [{ start: 3 + ending.length, end: text.length }])[0]).toEqual({ left: '', match: 'two', right: '', line: 2 });
      expect(concordanceRows(text, [{ start: text.length, end: 999 }])[0]).toEqual({ left: '', match: '', right: '', line: 3 });
    }
  });

  it('handles offsets in CRLF, empty lines and out-of-range note offsets', () => {
    expect(concordanceRows('a\r\n\r\nb', [{ start: 2, end: 5 }, { start: 3, end: 6 }, { start: -5, end: 100 }, { start: 100, end: 200 }])).toEqual([
      { left: 'a', match: '', right: '', line: 1 },
      { left: '', match: '', right: '', line: 2 },
      { left: '', match: 'a', right: '', line: 1 },
      { left: 'b', match: '', right: '', line: 3 },
    ]);
    expect(concordanceRows('', [{ start: -1, end: 10 }])).toEqual([{ left: '', match: '', right: '', line: 1 }]);
    expect(concordanceRows('text', [])).toEqual([]);
  });

  it('passes context limits through to every row', () => {
    expect(concordanceRows('abc\ndef', [{ start: 1, end: 2 }, { start: 5, end: 6 }], { maxSide: 0 })).toEqual([
      { left: '', match: 'b', right: '', line: 1 },
      { left: '', match: 'e', right: '', line: 2 },
    ]);
  });

  it('processes a 5 MB note with 10,000 matches within a calibrated time budget', () => {
    const line = `${'word '.repeat(50)}hit${' text'.repeat(54)}\n`;
    const text = line.repeat(Math.ceil(5 * 1024 * 1024 / line.length));
    const matches = Array.from({ length: 10_000 }, (_, i) => ({ start: i * line.length + 250, end: i * line.length + 253 }));
    const started = performance.now();
    const rows = concordanceRows(text, matches);
    const elapsed = performance.now() - started;
    expect(rows).toHaveLength(10_000);
    expect(rows.every((row, i) => row.match === 'hit' && row.line === i + 1 && row.left.length <= 60 && row.right.length <= 60)).toBe(true);
    expect(elapsed).toBeLessThan(budgetMs(text));
    console.info(`Concordance (budget ${budgetMs(text).toFixed(0)} ms, ${calibrationLines} lines scanned): ${text.length} bytes, ${rows.length} matches, ${elapsed.toFixed(1)} ms`);
  });

  it('processes 10,000 matches on one 5 MB line within a calibrated time budget', () => {
    const text = 'abc '.repeat(5 * 1024 * 1024 / 4);
    const matches = Array.from({ length: 10_000 }, (_, i) => ({ start: i * 400, end: i * 400 + 3 }));
    const started = performance.now();
    const rows = concordanceRows(text, matches);
    const elapsed = performance.now() - started;
    expect(rows).toHaveLength(10_000);
    expect(rows.every((row) => row.match === 'abc' && row.line === 1)).toBe(true);
    expect(elapsed).toBeLessThan(budgetMs(text));
    console.info(`Concordance single line: ${elapsed.toFixed(1)} ms`);
  });
});
