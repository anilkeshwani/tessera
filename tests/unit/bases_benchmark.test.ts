import { describe, expect, it } from 'vitest';
import { createRows, evaluateBase, parseBase } from '@/features/bases/engine';
import { makeSource, type TestNote } from './bases_testkit';
import { budgetMs } from '../timingBudget';

const N = 10_000;
const statuses = ['Open', 'Done', 'Planned', 'Reading'];
const notes: TestNote[] = Array.from({ length: N }, (_, i) => ({
  path: `Folder ${i % 50}/Note ${i}.md`,
  fm: { price: (i * 7) % 100, status: statuses[i % 4], rating: i % 5, due: `2024-0${(i % 9) + 1}-1${i % 9}` },
  tags: i % 3 === 0 ? ['#book', '#topic/a'] : ['#misc'],
  links: i % 10 === 0 ? ['Note 1'] : [],
  mtime: Date.UTC(2024, 0, 1) + i * 3600_000,
}));
const source = makeSource(notes);

describe('evaluateBase performance', () => {
  const def = parseBase(`filters:
  and:
    - file.ext == "md"
    - file.hasTag("book")
    - status != "Done"
formulas:
  ppu: "(price / (rating + 1)).toFixed(2)"
views:
  - type: table
    name: T
    order: [file.name, price, status, formula.ppu, file.mtime]
    filters: price > 10 && file.mtime > now() - "30 days"
    groupBy:
      property: status
      direction: ASC
    sort:
      - property: price
        direction: DESC
    summaries:
      price: Average
`);

  it('evaluates 10,000 notes in under 100 ms (best of 5, after warm-up)', () => {
    let best = Infinity;
    let last = null as ReturnType<typeof evaluateBase> | null;
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      last = evaluateBase(def, 0, createRows(source), { source, now: new Date(2024, 2, 1) });
      const dt = performance.now() - t0;
      if (i > 0) best = Math.min(best, dt);
    }
    console.log(`bases benchmark: ${N} notes, ${last!.total} matched, best ${best.toFixed(1)} ms`);
    expect(last!.errors).toEqual([]);
    expect(last!.total).toBeGreaterThan(0);
    expect(best).toBeLessThan(budgetMs(100));
  });

  it('a simple tag filter over 10,000 notes is fast', () => {
    const simple = parseBase('filters: file.hasTag("book")\nviews:\n  - name: T\n    order: [file.name, price]\n');
    const t0 = performance.now();
    const r = evaluateBase(simple, 0, createRows(source), { source });
    const dt = performance.now() - t0;
    console.log(`bases benchmark: simple filter ${dt.toFixed(1)} ms, ${r.total} rows`);
    expect(r.total).toBe(Math.ceil(N / 3));
    expect(dt).toBeLessThan(budgetMs(100));
  });
});
