import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const STATES = ['Built', 'Stock dialog', 'Not applicable', 'Missing', 'Out of scope'] as const;
type State = (typeof STATES)[number];

const doc = readFileSync(join(process.cwd(), 'docs/DIAGRAM_PARITY.md'), 'utf8');

/** Counts the rows of every function table by their Tessera column. */
function countRows(): { total: number; counts: Record<State, number>; unknown: string[] } {
  const counts = Object.fromEntries(STATES.map((s) => [s, 0])) as Record<State, number>;
  const unknown: string[] = [];
  let total = 0;
  for (const line of doc.split('\n')) {
    if (!line.startsWith('| ') || line.startsWith('| Stock function') || line.startsWith('|---')) continue;
    const state = line.split(' | ')[1]?.trim();
    total++;
    if ((STATES as readonly string[]).includes(state)) counts[state as State]++;
    else unknown.push(line);
  }
  return { total, counts, unknown };
}

describe('diagram parity table', () => {
  it('states counts that match its rows', () => {
    const { total, counts, unknown } = countRows();
    expect(unknown).toEqual([]);
    const head = /The (\d[\d,]*) rows for stock draw\.io [^ ]+ include ([^.]+)\./.exec(doc);
    expect(head, 'counts line').not.toBeNull();
    expect(Number(head![1].replace(/,/g, ''))).toBe(total);
    const stated: Record<string, number> = {};
    for (const m of head![2].matchAll(/(\d+) (Built|Stock dialog|Not applicable|Missing|Out of scope)/g)) stated[m[2]] = Number(m[1]);
    const actual = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
    expect(stated).toEqual(actual);
  });
});
