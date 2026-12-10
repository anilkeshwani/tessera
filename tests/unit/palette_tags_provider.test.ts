// @vitest-environment happy-dom
import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { createTagsProvider, isSubsequence, TAG_SCORE_LIMIT } from '@/features/core/palette/tagsProvider';

function appWith(tags: Map<string, number>): App {
  return { metadata: { tagCounts: () => tags }, workspace: { revealPane: () => {} } } as unknown as App;
}

function bigVault(n: number): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < n; i++) m.set(`#topic${i.toString(36)}/sub${i % 97}/item${(i * 7919) % 10007}`, (i % 50) + 1);
  m.set('#tide-pool', 3);
  return m;
}

describe('isSubsequence', () => {
  it('requires the characters in order', () => {
    expect(isSubsequence('tpl', 'tide-pool')).toBe(true);
    expect(isSubsequence('lpt', 'tide-pool')).toBe(false);
    expect(isSubsequence('', 'x')).toBe(true);
  });
});

describe('tags provider on a very large vault', () => {
  it('uses fuzzy normalization for accented names, spaced queries and incremental narrowing', () => {
    const app = appWith(new Map([['#résumé', 4], ['#field-notes', 2]]));
    const p = createTagsProvider(app);
    for (const q of ['r', 're', 'res', 'resu', 'resum', 'resume']) {
      expect(p.query(q).sections[0].items.map((i) => i.tag)).toEqual(['résumé']);
    }
    for (const q of ['f', 'field', 'field ', 'field n', 'field notes']) {
      expect(p.query(q).sections[0].items.map((i) => i.tag)).toEqual(['field-notes']);
    }
    expect(p.query('résumé').sections[0].items[0].ranges).toEqual([[0, 6]]);
  });
  const app = appWith(bigVault(100_000));
  const p = createTagsProvider(app);

  it('lists at most the score limit and reports every match in the count', () => {
    const empty = p.query('');
    expect(empty.sections[0].items.length).toBeLessThanOrEqual(TAG_SCORE_LIMIT);
    expect(empty.total).toBe(100_001);
    const r = p.query('tide');
    expect(r.sections[0].items.map((i) => i.tag)).toContain('tide-pool');
    expect(r.sections[0].items.length).toBeLessThanOrEqual(TAG_SCORE_LIMIT);
    expect(r.matches).toBeGreaterThanOrEqual(1);
  });

  it('gives the same answer typing character by character as typing the query at once', () => {
    const typed = createTagsProvider(app);
    for (const q of ['t', 'ti', 'tid', 'tide', 'tide-', 'tide-p']) typed.query(q);
    const stepwise = typed.query('tide-po');
    const direct = createTagsProvider(app).query('tide-po');
    expect(stepwise.matches).toBe(direct.matches);
    expect(stepwise.sections[0].items.map((i) => i.tag)).toEqual(direct.sections[0].items.map((i) => i.tag));
    expect(stepwise.sections[0].items[0].tag).toBe('tide-pool');
  });

  it('keeps each keystroke well under a frame once the first character narrowed the pool', () => {
    const typed = createTagsProvider(app);
    typed.query('t');
    const t = performance.now();
    typed.query('ti');
    typed.query('tid');
    typed.query('tide');
    const perKey = (performance.now() - t) / 3;
    // The unbounded version took 54 to 74 ms per key here; the bound is generous so a busy machine does not flake.
    expect(perKey).toBeLessThan(budgetMs(25));
  });
});
