import { describe, expect, it } from 'vitest';
import { laneKey, mapOrderPaths, MAX_ORDER_PATHS, orderedCards, orderFits, placeCards, renameLane } from '@/features/bases/boardOrder';
import { parseBase, serializeBase } from '@/features/bases/engine';
import { editTessera, tesseraOptions } from '@/features/bases/viewOptions';

const planned = laneKey('Planned');
const done = laneKey('Done');

describe('board order', () => {
  it('inserts a block at an original lane offset and keeps its relative order', () => {
    const order = placeCards(undefined, ['a.md', 'b.md', 'c.md', 'd.md'], ['a.md', 'c.md'], { lane: planned, index: 4 });
    expect(order).toEqual({ [planned]: ['b.md', 'd.md', 'a.md', 'c.md'] });
    const rows = ['a.md', 'b.md', 'c.md', 'd.md', 'new.md'].map((path) => ({ path }));
    expect(orderedCards(rows, order?.[planned]).map((r) => r.path)).toEqual(['b.md', 'd.md', 'a.md', 'c.md', 'new.md']);
  });

  it('removes a move from its source, inserts it across lanes and stores only changed lane orders', () => {
    expect(placeCards({ [planned]: ['b.md', 'a.md'] }, ['c.md', 'd.md'], ['b.md'], { lane: done, index: 1 }, new Map([['b.md', 'New/b.md']]))).toEqual({
      [planned]: ['a.md'], [done]: ['c.md', 'New/b.md', 'd.md'],
    });
    expect(placeCards(undefined, ['c.md'], ['b.md'], { lane: done, index: 0 })).toEqual({ [done]: ['b.md', 'c.md'] });
  });

  it('updates paths after renames and moves, removes deleted paths and drops empty orders', () => {
    const initial = { [planned]: ['a.md', 'b.md', 'c.md'], [done]: ['d.md'] };
    const changed = mapOrderPaths(initial, (path) => ({ 'a.md': 'New/A.md', 'b.md': null, 'c.md': 'New/A.md', 'd.md': null })[path] ?? (path === 'b.md' || path === 'd.md' ? null : path));
    expect(changed).toEqual({ [planned]: ['New/A.md'] });
    expect(mapOrderPaths(changed, (path) => path)).toBe(changed);
    expect(mapOrderPaths(changed, () => null)).toBeUndefined();
  });

  it('renames lane settings and distinguishes an empty lane from a lane called None', () => {
    const renamed = renameLane({
      added: ['Planned'], hidden: [planned], collapsed: [planned], laneOrder: [done, planned],
      limits: { [planned]: 4 }, cardOrder: { [planned]: ['a.md'] },
    }, planned, laneKey('None'), 'Planned', 'None');
    expect(renamed).toEqual({
      added: ['None'], hidden: [laneKey('None')], collapsed: [laneKey('None')], laneOrder: [done, laneKey('None')],
      limits: { [laneKey('None')]: 4 }, cardOrder: { [laneKey('None')]: ['a.md'] },
    });
    expect(laneKey(null)).not.toBe(laneKey('None'));
  });

  it('caps saved paths and UTF-8 bytes', () => {
    expect(orderFits({ [planned]: Array.from({ length: MAX_ORDER_PATHS }, (_, i) => `${i}.md`) })).toBe(true);
    expect(orderFits({ [planned]: Array(MAX_ORDER_PATHS + 1).fill('short.md') })).toBe(false);
    expect(orderFits({ [planned]: Array.from({ length: 5_000 }, (_, i) => `${'界'.repeat(100)}${i}.md`) })).toBe(false);
  });

  it('round trips the board through YAML while preserving unfamiliar keys and comments', () => {
    const source = `# Project views
futureRoot: true
views:
  - type: kanban
    name: Board
    groupBy: { property: status, direction: ASC }
    futureView: 8
    tessera:
      futureOptions: [one, two]
      board:
        futureBoard: keep
`;
    const base = parseBase(source);
    const view = base.views[0];
    editTessera(view, (t) => {
      t.board = { ...t.board, property: 'status', sort: 'manual', cardOrder: { [planned]: ['Studio/Sketch.md', 'Draft.md'] } };
    });
    const saved = serializeBase(base, source);
    expect(saved).toContain('# Project views');
    expect(saved).toContain('futureRoot: true');
    expect(saved).toContain('futureView: 8');
    expect(tesseraOptions(parseBase(saved).views[0])).toEqual({
      futureOptions: ['one', 'two'],
      board: { futureBoard: 'keep', property: 'status', sort: 'manual', cardOrder: { [planned]: ['Studio/Sketch.md', 'Draft.md'] } },
    });
  });
});
