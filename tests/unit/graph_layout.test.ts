import { describe, expect, it } from 'vitest';
import { graphHash, LayoutEngine, type LayoutTick } from '@/features/graph/layoutCore';
import { ForceSim, mulberry32 } from '@/features/graph/sim';
import { SpatialGrid } from '@/features/graph/spatial';
import { LabelLayer } from '@/features/graph/render/labels';
import type { GraphTheme } from '@/features/graph/render/types';

/** Two dense communities joined by one bridge. */
function twoClusters(size: number) {
  const rnd = mulberry32(3);
  const ids = Array.from({ length: size * 2 }, (_, i) => `n${i}`);
  const links: number[] = [];
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < size; i++) {
      for (let k = 0; k < 3; k++) {
        const j = Math.floor(rnd() * size);
        if (j !== i) links.push(c * size + i, c * size + j);
      }
    }
  }
  links.push(0, size);
  return { ids, links: Uint32Array.from(links) };
}

/** Runs the engine with its scheduling paused, stepping ticks by hand. */
async function engineFor(g: { ids: string[]; links: Uint32Array }, seeds?: Float32Array) {
  const ticks: LayoutTick[] = [];
  const engine = new LayoutEngine((t) => ticks.push({ ...t, positions: t.positions.slice() }));
  engine.handle({ type: 'pause', paused: true });
  engine.handle({ type: 'graph', version: 1, ids: g.ids, links: g.links, seeds });
  await Promise.resolve();
  return { engine, ticks, last: () => ticks[ticks.length - 1] };
}

const dist = (p: Float32Array, a: number, b: number) => Math.hypot(p[a * 2] - p[b * 2], p[a * 2 + 1] - p[b * 2 + 1]);

describe('layout engine', () => {
  it('is deterministic for the same graph', async () => {
    const g = twoClusters(150);
    const a = await engineFor(g);
    const b = await engineFor(g);
    a.engine.step(60);
    b.engine.step(60);
    expect(a.engine.sim.x).toEqual(b.engine.sim.x);
    expect(a.engine.sim.y).toEqual(b.engine.sim.y);
  });

  it('converges: movement dies down and communities separate', async () => {
    const g = twoClusters(200);
    const { engine } = await engineFor(g);
    const sim = engine.sim;
    let moved = 0;
    for (let k = 0; k < 400; k++) {
      const x0 = Float64Array.from(sim.x);
      engine.step(1);
      moved = 0;
      for (let i = 0; i < sim.n; i++) moved = Math.max(moved, Math.abs(sim.x[i] - x0[i]));
    }
    expect(engine.currentAlpha).toBeLessThan(0.002);
    expect(moved).toBeLessThan(0.5);
    // Centroids of the two communities sit farther apart than the communities are wide.
    const centroid = (c: number) => {
      let x = 0;
      let y = 0;
      for (let i = c * 200; i < c * 200 + 200; i++) {
        x += sim.x[i];
        y += sim.y[i];
      }
      return [x / 200, y / 200];
    };
    const [a, b] = [centroid(0), centroid(1)];
    let spread = 0;
    for (let i = 0; i < 200; i++) spread += Math.hypot(sim.x[i] - a[0], sim.y[i] - a[1]);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(spread / 200);
  });

  it('nudges the layout for an added node instead of restarting', async () => {
    const g = twoClusters(150);
    const { engine, ticks } = await engineFor(g);
    engine.step(400);
    const n = g.ids.length;
    const before = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      before[i * 2] = engine.sim.x[i];
      before[i * 2 + 1] = engine.sim.y[i];
    }
    const seeds = before.slice();
    const grown = { ids: [...g.ids, 'new'], links: Uint32Array.from([...g.links, n, 5]) };
    const withNew = new Float32Array((n + 1) * 2).fill(NaN);
    withNew.set(seeds);
    engine.handle({ type: 'graph', version: 2, ids: grown.ids, links: grown.links, seeds: withNew });
    await Promise.resolve();
    const first = ticks[ticks.length - 1];
    expect(first.version).toBe(2);
    expect(first.origin).toBe('partial');
    // The new node starts beside its neighbor.
    expect(dist(first.positions, n, 5)).toBeLessThan(60);
    expect(engine.currentAlpha).toBeLessThan(0.1);
    engine.step(120);
    const after = engine.sim;
    let shift = 0;
    for (let i = 0; i < n; i++) shift += Math.hypot(after.x[i] - before[i * 2], after.y[i] - before[i * 2 + 1]);
    let extent = 0;
    for (let i = 0; i < n; i++) extent = Math.max(extent, Math.abs(before[i * 2]), Math.abs(before[i * 2 + 1]));
    // Existing nodes move by a few percent of the layout size at most.
    expect(shift / n).toBeLessThan(extent * 0.05);
  });

  it('keeps pinned nodes in place and frees them on unpin', async () => {
    const g = twoClusters(60);
    const { engine } = await engineFor(g);
    engine.handle({ type: 'drag', index: 3, x: 500, y: -500 });
    engine.handle({ type: 'release', index: 3, pin: true });
    engine.step(50);
    expect(engine.sim.x[3]).toBe(500);
    expect(engine.sim.y[3]).toBe(-500);
    engine.handle({ type: 'unpin', index: -1 });
    engine.step(50);
    expect(engine.sim.x[3]).not.toBe(500);
  });

  it('recycles position buffers instead of allocating per post', async () => {
    const g = twoClusters(50);
    const posted: ArrayBuffer[] = [];
    const engine = new LayoutEngine((t) => {
      posted.push(t.positions.buffer as ArrayBuffer);
      engine.handle({ type: 'recycle', buffer: t.positions.buffer as ArrayBuffer });
    });
    engine.handle({ type: 'graph', version: 1, ids: g.ids, links: g.links });
    await new Promise((r) => setTimeout(r, 120));
    engine.handle({ type: 'dispose' });
    expect(posted.length).toBeGreaterThan(1);
    expect(new Set(posted).size).toBe(1);
  });

  it('hashes graphs by ids and links', () => {
    const g = twoClusters(20);
    expect(graphHash(g.ids, g.links)).toBe(graphHash([...g.ids], g.links.slice()));
    expect(graphHash(g.ids, g.links)).not.toBe(graphHash(g.ids, g.links.slice(2)));
  });
});

describe('Barnes-Hut repulsion', () => {
  it('matches the exact pairwise force within a few percent', () => {
    const n = 400;
    const rnd = mulberry32(9);
    const sim = new ForceSim();
    sim.setNodes(n);
    sim.setLinks(new Uint32Array(0));
    for (let i = 0; i < n; i++) {
      sim.x[i] = (rnd() - 0.5) * 1000;
      sim.y[i] = (rnd() - 0.5) * 1000;
    }
    const x = Float64Array.from(sim.x);
    const y = Float64Array.from(sim.y);
    const params = { charge: -100, theta: 0.9, distanceMax: 1e9, linkDistance: 30, linkStrength: 1, gravity: 0, velocityDecay: 0 };
    sim.tick(1, params);
    let err = 0;
    let norm = 0;
    for (let i = 0; i < n; i++) {
      let ex = 0;
      let ey = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const dx = x[j] - x[i];
        const dy = y[j] - y[i];
        const l = dx * dx + dy * dy;
        ex += (dx * -100) / l;
        ey += (dy * -100) / l;
      }
      // With no velocity decay the first tick's velocity is the force (after centering, which shifts all equally).
      err += Math.hypot(sim.vx[i] - ex, sim.vy[i] - ey);
      norm += Math.hypot(ex, ey);
    }
    expect(err / norm).toBeLessThan(0.05);
  });
});

describe('spatial grid', () => {
  it('finds the same node as a linear scan', () => {
    const n = 3000;
    const rnd = mulberry32(4);
    const pos = new Float32Array(n * 2);
    const radii = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 2] = (rnd() - 0.5) * 4000;
      pos[i * 2 + 1] = (rnd() - 0.5) * 4000;
      radii[i] = 3 + rnd() * 12;
    }
    const grid = new SpatialGrid();
    grid.build(pos, radii, n, (i) => i % 97 === 0, 1);
    for (let q = 0; q < 500; q++) {
      const wx = (rnd() - 0.5) * 4000;
      const wy = (rnd() - 0.5) * 4000;
      const slop = 6;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < n; i++) {
        if (i % 97 === 0) continue;
        const d2 = (pos[i * 2] - wx) ** 2 + (pos[i * 2 + 1] - wy) ** 2;
        const r = radii[i] + slop;
        if (d2 <= r * r && d2 < bestD) {
          bestD = d2;
          best = i;
        }
      }
      expect(grid.pick(pos, wx, wy, grid.largestRadius + slop, (i) => radii[i] + slop)).toBe(best);
    }
    // A node exactly under the pointer is found.
    expect(grid.pick(pos, pos[10], pos[11], grid.largestRadius, (i) => radii[i])).toBe(5);
  });
});

describe('label culling', () => {
  function fakeCanvas() {
    const calls: { text: string; x: number; y: number }[] = [];
    const ctx = {
      setTransform() {},
      clearRect() {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      strokeText() {},
      fillText: (text: string, x: number, y: number) => calls.push({ text, x, y }),
    };
    return { canvas: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, calls };
  }
  const theme = { bg: [1, 1, 1, 1], text: [0, 0, 0, 1], font: 'sans-serif', labelFont: 'sans-serif', labelThreshold: 4.2 } as unknown as GraphTheme;

  it('skips labels that would overlap a more important one', () => {
    const { canvas, calls } = fakeCanvas();
    const layer = new LabelLayer(canvas);
    layer.resize(800, 600, 1);
    // Three nodes stacked at nearly the same spot plus one far away; all large enough to label.
    const positions = Float32Array.from([0, 0, 2, 1, -2, 1, 300, 200]);
    const radii = Float32Array.from([20, 10, 10, 10]);
    const input = {
      labels: ['Hub', 'Close one', 'Close two', 'Far'],
      order: Uint32Array.from([0, 1, 2, 3]),
      positions, radii, flags: new Uint8Array(4), hover: -1, dim: 0, neighbors: 0, selected: -1, textFade: 0, enter: 1,
    };
    const drawn = layer.render({ x: 0, y: 0, zoom: 1 }, input, theme);
    expect(calls.map((c) => c.text)).toEqual(['Hub', 'Far']);
    expect(drawn).toBe(2);
  });

  it('fades small nodes out when zoomed out', () => {
    const { canvas, calls } = fakeCanvas();
    const layer = new LabelLayer(canvas);
    layer.resize(800, 600, 1);
    const input = {
      labels: ['Hub', 'Leaf'],
      order: Uint32Array.from([0, 1]),
      positions: Float32Array.from([0, 0, 0, 400]), radii: Float32Array.from([40, 4]), flags: new Uint8Array(2),
      hover: -1, dim: 0, neighbors: 0, selected: -1, textFade: 0, enter: 1,
    };
    layer.render({ x: 0, y: 0, zoom: 0.3 }, input, theme);
    expect(calls.map((c) => c.text)).toEqual(['Hub']);
  });
});
