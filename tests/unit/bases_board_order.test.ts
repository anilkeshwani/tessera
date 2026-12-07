import { describe, expect, it } from 'vitest';
import { laneKey, mapOrderPaths, MAX_ORDER_PATHS, orderedCards, orderFits, patchLaneOrders, placeCards, renameLane } from '@/features/bases/boardOrder';
import { parseBase, serializeBase } from '@/features/bases/engine';
import { editTessera, tesseraOptions } from '@/features/bases/viewOptions';

const planned = laneKey('Planned');
const done = laneKey('Done');

describe('board order', () => {
  it('inserts a block at an original lane offset and keeps its relative order', () => {
    const order = placeCards(undefined, ['a.md', 'b.md', 'c.md', 'd.md'], ['a.md', 'c.md'], { lane: planned, index: 4 });
    expect(order).toEqual({ [planned]: { moves: [{ paths: ['a.md', 'c.md'], after: 'd.md' }] } });
    const rows = ['a.md', 'b.md', 'c.md', 'd.md', 'new.md'].map((path) => ({ path }));
    expect(orderedCards(rows, order?.[planned]).map((r) => r.path)).toEqual(['b.md', 'd.md', 'a.md', 'c.md', 'new.md']);
  });

  it('keeps untouched lane orders and stores an anchor and the moved path', () => {
    expect(placeCards({ [planned]: ['b.md', 'a.md'] }, ['c.md', 'd.md'], ['b.md'], { lane: done, index: 1 }, new Map([['b.md', 'New/b.md']]))).toEqual({
      [planned]: ['b.md', 'a.md'], [done]: { moves: [{ paths: ['New/b.md'], before: 'd.md' }] },
    });
    const target = Array.from({ length: 5_000 }, (_, i) => `${i}.md`);
    const order = placeCards(undefined, target, [target[0]], { lane: done, index: target.length - 1 });
    expect(order).toEqual({ [done]: { moves: [{ paths: ['0.md'], before: '4999.md' }] } });
    expect(orderedCards(target.map((path) => ({ path })), order?.[done]).slice(-3).map((row) => row.path))
      .toEqual(['4998.md', '0.md', '4999.md']);
    expect(placeCards(order, target, [target[0]], { lane: done, index: 0 })).toBe(order);
  });

  it('maps a saved move and its anchor through renames while keeping a different edit', () => {
    const original = { [done]: { moves: [{ paths: ['a.md'], before: 'b.md' }] } };
    const current = { [planned]: { moves: [{ paths: ['c.md'] }] } };
    const result = patchLaneOrders(current, original, [done], (path) => 'Renamed/' + path);
    expect(result).toEqual({
      ...current, [done]: { moves: [{ paths: ['Renamed/a.md'], before: 'Renamed/b.md' }] },
    });
    expect(patchLaneOrders(result, undefined, [done], (path) => path)).toEqual(current);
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
    expect(orderFits({ [planned]: { moves: [{ paths: Array.from({ length: MAX_ORDER_PATHS }, (_, i) => `${i}.md`) }] } })).toBe(true);
    expect(orderFits({ [planned]: { moves: [{ paths: Array(MAX_ORDER_PATHS).fill('short.md'), before: 'anchor.md' }] } })).toBe(false);
    expect(orderFits({ [planned]: { moves: [{ paths: Array.from({ length: 250 }, (_, i) => `${'界'.repeat(100)}${i}.md`) }] } })).toBe(false);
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
