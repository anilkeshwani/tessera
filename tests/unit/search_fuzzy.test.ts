import { describe, it, expect } from 'vitest';
import { fuzzyMatch, fuzzyMatchPrepared, prepareFuzzy, prepareFuzzyQuery } from '@/core/search/fuzzy';
import { budgetMs } from '../timingBudget';

function score(q: string, t: string): number {
  const r = fuzzyMatch(q, t);
  expect(r, `${q} in ${t}`).not.toBeNull();
  return r!.score;
}

function highlighted(q: string, t: string): string[] {
  return fuzzyMatch(q, t)!.ranges.map(([a, b]) => t.slice(a, b));
}

describe('fuzzyMatch', () => {
  it('ranks word-start matches above scattered ones', () => {
    expect(score('dn', 'Daily note')).toBeGreaterThan(score('dn', 'random noise'));
  });

  it('ranks camelCase boundaries above plain interior matches', () => {
    expect(score('fm', 'fileManager.ts')).toBeGreaterThan(score('fm', 'info format'));
  });

  it('rewards path segment starts', () => {
    expect(score('nt', 'notes/today.md')).toBeGreaterThan(score('nt', 'fonts.md'));
    expect(score('nt', 'notes/today.md')).toBeGreaterThan(score('nt', 'notes_today.md') - 1);
  });

  it('prefers the shorter text on otherwise equal matches', () => {
    expect(score('abc', 'abc')).toBeGreaterThan(score('abc', 'abc and some more text'));
  });

  it('picks the best alignment instead of the first greedy one', () => {
    const r = fuzzyMatch('ab', 'a xx ab')!;
    expect(r.ranges).toEqual([[5, 7]]);
  });

  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('xyz', 'Daily note')).toBeNull();
    expect(fuzzyMatch('ba', 'ab')).toBeNull();
    expect(fuzzyMatch('abcd', 'abc')).toBeNull();
  });

  it('matches an empty or whitespace-only query with no ranges', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, ranges: [] });
    expect(fuzzyMatch('  ', 'anything')).toEqual({ score: 0, ranges: [] });
  });

  it('ignores whitespace in the query', () => {
    expect(fuzzyMatch('d n', 'Daily note')!.ranges).toEqual(fuzzyMatch('dn', 'Daily note')!.ranges);
  });

  it('reports ranges as merged [start, end) runs', () => {
    expect(fuzzyMatch('note', 'Daily note')!.ranges).toEqual([[6, 10]]);
    expect(highlighted('dn', 'Daily note')).toEqual(['D', 'n']);
    expect(fuzzyMatch('dn', 'Daily note')!.ranges).toEqual([[0, 1], [6, 7]]);
  });

  it('is case-insensitive in both directions', () => {
    expect(fuzzyMatch('DAILY', 'daily note')!.ranges).toEqual([[0, 5]]);
    expect(fuzzyMatch('daily', 'DAILY NOTE')!.ranges).toEqual([[0, 5]]);
  });

  it('keeps indices valid when lowercasing changes the string length', () => {
    const text = 'İstanbul notes';
    expect(text.toLowerCase().length).not.toBe(text.length);
    const r = fuzzyMatch('notes', text)!;
    expect(r.ranges).toEqual([[9, 14]]);
    expect(text.slice(r.ranges[0][0], r.ranges[0][1])).toBe('notes');
  });

  it('handles accents, CJK and surrogate pairs', () => {
    expect(fuzzyMatch('café', 'Café au lait')!.ranges).toEqual([[0, 4]]);
    expect(fuzzyMatch('日記', '2026 日記')!.ranges).toEqual([[5, 7]]);
    const r = fuzzyMatch('🙂a', 'x 🙂ab')!;
    expect(r.ranges).toEqual([[2, 5]]);
  });

  it('gives prepared and one-shot matching the same result', () => {
    const p = prepareFuzzy('projects/Alpha Plan.md');
    expect(fuzzyMatchPrepared('ap', p)).toEqual(fuzzyMatch('ap', 'projects/Alpha Plan.md'));
    expect(fuzzyMatchPrepared(prepareFuzzyQuery('A P'), p)).toEqual(fuzzyMatch('ap', 'projects/Alpha Plan.md'));
  });
});

describe('fuzzyMatch performance', () => {
  it('matches 10,000 prepared names with a 3-char query quickly', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const alphabet = 'abcdefghijklmnopqrstuvwxyz     /_-ABCDEFG0123';
    const names = Array.from({ length: 10_000 }, () => {
      const len = 20 + Math.floor(rnd() * 21);
      let s = '';
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)];
      return prepareFuzzy(s);
    });
    const run = (q: string) => {
      let hits = 0;
      for (const p of names) if (fuzzyMatchPrepared(q, p)) hits++;
      return hits;
    };
    for (let i = 0; i < 5; i++) run('aeo');
    const t0 = performance.now();
    const hits = run('aeo');
    const ms = performance.now() - t0;
    console.log(`fuzzy 10k names, 3-char query: ${ms.toFixed(2)} ms (${hits} hits)`);
    expect(hits).toBeGreaterThan(0);
    expect(ms).toBeLessThan(budgetMs(40));
  });
});

describe('fuzzy matching with accents', () => {
  it('ignores accents and highlights the original characters', async () => {
    const { fuzzyMatch } = await import('@/core/search/fuzzy');
    const m = fuzzyMatch('sao paulo', 'São Paulo')!;
    expect(m).not.toBeNull();
    expect(m.ranges.map(([s, e]) => 'São Paulo'.slice(s, e)).join('')).toBe('SãoPaulo');
    const s = fuzzyMatch('strasse', 'Die Straße')!;
    expect(s.ranges.map(([a, b]) => 'Die Straße'.slice(a, b)).join('')).toBe('Straße');
    expect(fuzzyMatch('resume', 'Résumé')).not.toBeNull();
    expect(fuzzyMatch('lodz', 'Łódź')).not.toBeNull();
  });

  it('ranks an exact-accent match above a folded one', async () => {
    const { fuzzyMatch } = await import('@/core/search/fuzzy');
    expect(fuzzyMatch('résumé', 'Résumé')!.score).toBeGreaterThan(fuzzyMatch('résumé', 'Resume')!.score);
    expect(fuzzyMatch('resume', 'Resume')!.score).toBeGreaterThan(fuzzyMatch('resume', 'Résumé')!.score);
  });
});
