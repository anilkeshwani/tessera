import { describe, expect, it } from 'vitest';
import { createBoardEvaluation } from '@/features/bases/boardEvaluation';
import { createRows, evaluateBase, parseBase } from '@/features/bases/engine';
import { makeSource, type TestNote } from './bases_testkit';

const base = parseBase(`
filters: { and: ['file.inFolder("Plans")', 'file.ext == "md"'] }
views:
  - type: kanban
    name: Board
    groupBy: { property: status, direction: DESC }
    order: [file.name, status, effort]
    sort: [{ property: effort, direction: ASC }]
    summaries: { effort: Sum }
`);
const fixture: TestNote[] = [
  { path: 'Plans/First.md', fm: { status: 'Open', effort: 4 } },
  { path: 'Plans/Second.md', fm: { status: 'Done', effort: 5 } },
  { path: 'Plans/Third.md', fm: { status: 'Done', effort: 7 } },
  { path: 'Plans/Fourth.md', fm: { status: 'Done', effort: 5 } },
  { path: 'Plans/Deferred.md', fm: { status: 'Deferred', effort: 4 } },
  { path: 'Elsewhere.md', fm: { status: 'Open' } },
];

describe('incremental board evaluation', () => {
  it('reuses unaffected lanes and matches a full evaluation after a move and an edit', () => {
    const ctx = { source: makeSource(fixture) };
    const rows = createRows(ctx.source);
    const result = evaluateBase(base, 0, rows, ctx);
    const update = createBoardEvaluation(base, 0, result, ctx, rows)!;
    const deferred = result.groups!.find((g) => g.label === 'Deferred');
    const moved = fixture.map((r, i) => i === 0 ? { ...r, fm: { status: 'Done', effort: 5 } } : r);
    const newContext = { source: makeSource(moved) };
    const updated = update(new Set([fixture[0].path]), newContext)!;
    expect(updated.groups!.find((g) => g.label === 'Deferred')).toBe(deferred);
    const flat = (r: typeof result) => r.groups!.map((g) => [g.label, g.rows.map((r) => [r.path, r.cells]), g.summaries]);
    expect(flat(updated)).toEqual(flat(evaluateBase(base, 0, createRows(newContext.source), newContext)));
    const edited = { source: makeSource(moved.map((r, i) => i === 2 ? { ...r, fm: { status: 'Done', effort: 2 } } : r)) };
    expect(flat(update(new Set([fixture[2].path]), edited)!)).toEqual(flat(evaluateBase(base, 0, createRows(edited.source), edited)));
  });

  it('evaluates a formula cover outside the shown columns of a board', () => {
    const cover = structuredClone(base);
    cover.formulas.picture = 'image("fixture.png")';
    cover.views[0].image = 'formula.picture';
    const ctx = { source: makeSource(fixture) };
    const rows = createRows(ctx.source);
    expect(evaluateBase(cover, 0, rows, ctx).rows[0].cover).toMatchObject({ kind: 'image', value: 'fixture.png' });
    cover.views[0].type = 'table';
    expect(evaluateBase(cover, 0, rows, ctx).rows[0].cover).toBeUndefined();
  });

  it('falls back for global dependencies and inferred type changes', () => {
    const global = structuredClone(base);
    global.views[0].filters = 'file.backlinks.length > 0';
    const ctx = { source: makeSource(fixture) };
    const rows = createRows(ctx.source);
    expect(createBoardEvaluation(global, 0, evaluateBase(global, 0, rows, ctx), ctx, rows)).toBeNull();
    const update = createBoardEvaluation(base, 0, evaluateBase(base, 0, rows, ctx), ctx, rows)!;
    expect(update(new Set([fixture[0].path]), { source: makeSource(fixture, { effort: 'number' }) })).toBeNull();
  });
});
