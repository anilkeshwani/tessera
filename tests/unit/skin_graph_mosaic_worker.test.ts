import { describe, expect, it } from 'vitest';
import { LayoutEngine, type LayoutMosaic, type LayoutTick } from '@/features/graph/layoutCore';

describe('layout worker mosaic request', () => {
  it('answers with one tile per node for the current graph and ignores stale versions', async () => {
    const out: (LayoutTick | LayoutMosaic)[] = [];
    const engine = new LayoutEngine((m) => out.push(m));
    engine.handle({ type: 'pause', paused: true });
    const ids = ['A/a.md', 'A/b.md', 'B/c.md', 'B/d.md', 'root.md'];
    const links = Uint32Array.from([0, 1, 1, 2, 2, 3, 3, 4]);
    engine.handle({ type: 'graph', version: 3, ids, links });
    await Promise.resolve();
    const groups = Int32Array.from([1, 1, 2, 2, 0]);
    const degree = Uint32Array.from([1, 2, 2, 2, 1]);
    engine.handle({ type: 'mosaic', version: 2, groups, degree, cell: 18 });
    expect(out.filter((m) => m.type === 'mosaic')).toHaveLength(0);
    engine.handle({ type: 'mosaic', version: 3, groups, degree, cell: 18 });
    const answer = out.find((m): m is LayoutMosaic => m.type === 'mosaic')!;
    expect(answer.version).toBe(3);
    expect(answer.x.length).toBe(5);
    const cells = new Set<string>();
    for (let i = 0; i < 5; i++) cells.add(`${answer.x[i]},${answer.y[i]}`);
    expect(cells.size).toBe(5);
  });
});
