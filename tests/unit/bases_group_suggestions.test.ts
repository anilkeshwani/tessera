import { expect, it } from 'vitest';
import { createRows, evaluateBase, parseBase } from '@/features/bases/engine';
import { suggestGroups } from '@/features/bases/groupSuggestions';
import type { ColumnInfo } from '@/features/bases/layout';
import { makeSource } from './bases_testkit';

function fixture(count: number) {
  const source = makeSource(Array.from({ length: count }, (_, i) => ({ path: `Sample ${i}.md`, fm: {
    description: `An invented observation ${i}`, status: i % 2 ? 'Open' : 'Closed', done: i % 3 === 0, tags: ['sample'], category: `Group ${i % 31}`,
  } })));
  const result = evaluateBase(parseBase('views:\n  - type: kanban\n    name: Board\n    order: [description, done, tags, status, category]\n'), 0, createRows(source), { source });
  const types = ['text', 'checkbox', 'tags', 'select', 'select'] as const;
  const infos: ColumnInfo[] = result.columns.map((col, index) => ({ col, index, type: types[index], color: () => 'gray' }));
  return { infos, rows: result.rows };
}

it('prefers select, tags and checkbox columns and rejects 790 unique descriptions and 31 categories', async () => {
  const { infos, rows } = fixture(790);
  expect((await suggestGroups(infos, rows, () => false)).map((i) => i.col.id)).toEqual(['status', 'tags', 'done']);
});

it('rejects values distinct in more than half the rows', async () => {
  const { infos, rows } = fixture(3);
  expect((await suggestGroups(infos, rows, () => false)).map((i) => i.col.id)).toEqual(['tags']);
});

it('stops when the board changes or unmounts', async () => {
  const { infos, rows } = fixture(100);
  expect(await suggestGroups(infos, rows, () => true)).toEqual([]);
});
