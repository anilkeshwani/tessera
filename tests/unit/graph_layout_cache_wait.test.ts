import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredLayout } from '@/features/graph/layoutCache';

const lookup = vi.hoisted(() => ({ delay: 0, value: null as StoredLayout | null }));
vi.mock('@/features/graph/layoutCache', () => ({
  loadLayout: () => new Promise((r) => setTimeout(() => r(lookup.value), lookup.delay)),
  saveLayout: async () => {},
  clearLayout: async () => {},
  warmLayoutCache: () => {},
}));

const { graphHash, LayoutEngine } = await import('@/features/graph/layoutCore');
type Tick = import('@/features/graph/layoutCore').LayoutTick;

const ids = ['a', 'b', 'c', 'd'];
const links = Uint32Array.from([0, 1, 1, 2, 2, 3]);
const params = { center: 0.5, repel: 10, linkStrength: 0.6, linkDistance: 160 };
const stored = (): StoredLayout => ({
  hash: graphHash(ids, links),
  ids,
  pos: Float32Array.from([1000, 1000, 1100, 1000, 1200, 1000, 1300, 1000]),
  pins: null,
  params: JSON.stringify(params),
});

function engine() {
  const ticks: (Tick & { at: number })[] = [];
  const e = new LayoutEngine((t) => ticks.push({ ...t, positions: t.positions.slice(), at: performance.now() }));
  return { e, ticks };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  lookup.delay = 0;
  lookup.value = null;
});

describe('layout engine: stored layout lookup', () => {
  it.each([1, 120])('keeps cached positions and replaces saved pins with a %i ms lookup', async (delay) => {
    lookup.delay = delay;
    lookup.value = stored();
    lookup.value.pins = lookup.value.pos.slice();
    const { e } = engine();
    e.handle({ type: 'pause', paused: true });
    e.handle({ type: 'graph', version: 1, ids, links, cacheKey: 'k', restorePins: Float64Array.from([-10, -20, NaN, NaN, NaN, NaN, NaN, NaN]), transitionMs: 0 });
    await wait(delay + 80);
    expect(e.sim.x[0]).toBe(-10);
    expect(e.sim.y[0]).toBe(-20);
    expect(e.sim.fx[0]).toBe(-10);
    expect(e.sim.x[1]).toBe(1100);
    expect(e.sim.fx[1]).toBeNaN();
    e.handle({ type: 'dispose' });
  });

  it('waits for a quick lookup and starts from the stored layout', async () => {
    lookup.delay = 1;
    lookup.value = stored();
    const { e, ticks } = engine();
    e.handle({ type: 'graph', version: 1, ids, links, cacheKey: 'k' });
    await wait(40);
    expect(ticks[0].origin).toBe('cache');
    expect(ticks[0].positions[0]).toBe(1000);
    e.handle({ type: 'dispose' });
  });

  it('posts seeded positions first when the lookup is slow, then applies the stored layout', async () => {
    lookup.delay = 120;
    lookup.value = stored();
    const { e, ticks } = engine();
    const t0 = performance.now();
    e.handle({ type: 'graph', version: 1, ids, links, cacheKey: 'k' });
    await wait(80);
    // One frame from the seeds, then nothing while the lookup is pending.
    expect(ticks).toHaveLength(1);
    expect(ticks[0].origin).toBe('fresh');
    expect(ticks[0].at - t0).toBeLessThan(80);
    expect(ticks[0].positions[0]).not.toBe(1000);
    await wait(120);
    const next = ticks[1];
    expect(next.origin).toBe('cache');
    expect(Array.from(next.positions)).toEqual(Array.from(stored().pos));
    e.handle({ type: 'dispose' });
  });

  it('keeps a drag made before a slow lookup answers', async () => {
    lookup.delay = 100;
    lookup.value = stored();
    const { e, ticks } = engine();
    e.handle({ type: 'graph', version: 1, ids, links, cacheKey: 'k' });
    await wait(50);
    e.handle({ type: 'drag', index: 0, x: -5, y: -5 });
    await wait(120);
    const last = ticks[ticks.length - 1];
    expect(last.origin).not.toBe('cache');
    expect(last.positions[0]).toBe(-5);
    e.handle({ type: 'dispose' });
  });
});
