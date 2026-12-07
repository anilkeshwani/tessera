import { describe, expect, it } from 'vitest';
import { diffLines, hunkKind, splitLines, type LineHunk } from '@/features/git/gutter/lineDiff';
import { budgetMs } from '../timingBudget';

const L = (s: string) => s.split('');

function apply(a: string[], b: string[], hunks: LineHunk[]): string[] {
  const out: string[] = [];
  let ai = 0;
  for (const h of hunks) {
    while (ai < h.oldStart) out.push(a[ai++]);
    out.push(...b.slice(h.newStart, h.newStart + h.newCount));
    ai += h.oldCount;
  }
  while (ai < a.length) out.push(a[ai++]);
  return out;
}

describe('diffLines', () => {
  it('returns nothing for equal text', () => {
    expect(diffLines(L('abc'), L('abc'))).toEqual([]);
  });

  it('finds an added, a deleted and a modified line', () => {
    expect(diffLines(L('ac'), L('abc'))).toEqual([{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1 }]);
    expect(diffLines(L('abc'), L('ac'))).toEqual([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 0 }]);
    const [h] = diffLines(L('abc'), L('aXc'));
    expect(h).toEqual({ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 });
    expect(hunkKind(h)).toBe('modified');
    expect(hunkKind({ oldStart: 0, oldCount: 0, newStart: 0, newCount: 2 })).toBe('added');
    expect(hunkKind({ oldStart: 0, oldCount: 2, newStart: 0, newCount: 0 })).toBe('deleted');
  });

  it('handles empty sides', () => {
    expect(diffLines([], L('ab'))).toEqual([{ oldStart: 0, oldCount: 0, newStart: 0, newCount: 2 }]);
    expect(diffLines(L('ab'), [])).toEqual([{ oldStart: 0, oldCount: 2, newStart: 0, newCount: 0 }]);
  });

  it('reconstructs the new text from random edits', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let t = 0; t < 300; t++) {
      const a = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 5)));
      const b = a.slice();
      for (let e = Math.floor(rnd() * 6); e > 0; e--) {
        const i = Math.floor(rnd() * (b.length + 1));
        if (rnd() < 0.5) b.splice(i, 1);
        else b.splice(i, 0, String(Math.floor(rnd() * 5)));
      }
      const hunks = diffLines(a, b);
      expect(apply(a, b, hunks)).toEqual(b);
      for (let i = 1; i < hunks.length; i++) expect(hunks[i].oldStart).toBeGreaterThan(hunks[i - 1].oldStart + hunks[i - 1].oldCount - 1);
    }
  });

  it('is minimal for a single moved-in line', () => {
    const hunks = diffLines(L('abcdef'), L('abcXdef'));
    expect(hunks).toEqual([{ oldStart: 3, oldCount: 0, newStart: 3, newCount: 1 }]);
  });

  it('falls back to one block past the cost cap and still reconstructs', () => {
    const a = Array.from({ length: 400 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 400 }, (_, i) => `b${i}`);
    const hunks = diffLines(a, b, 50);
    expect(hunks).toEqual([{ oldStart: 0, oldCount: 400, newStart: 0, newCount: 400 }]);
  });

  it('diffs a 10,000-line note with scattered edits quickly', () => {
    const a = Array.from({ length: 10_000 }, (_, i) => `line ${i}`);
    const b = a.slice();
    b[100] = 'changed';
    b.splice(5000, 0, 'inserted');
    b.splice(9000, 3);
    const t = performance.now();
    const hunks = diffLines(a, b);
    expect(performance.now() - t).toBeLessThan(budgetMs(100));
    expect(apply(a, b, hunks)).toEqual(b);
    expect(hunks).toHaveLength(3);
  });
});

describe('splitLines', () => {
  it('drops the empty tail after a final newline', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\nb')).toEqual(['a', 'b']);
    expect(splitLines('')).toEqual([]);
    expect(splitLines('\n')).toEqual(['']);
  });
});
