import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import { mosaicLattice, type MosaicNode } from '@/features/skin/panes/mosaicLattice';

type Layout = ReturnType<typeof mosaicLattice>;

function fixture(count: number, groups: number, coincident = false): MosaicNode[] {
  return Array.from({ length: count }, (_, id) => {
    const group = id % groups;
    return {
      id: id * 7 + 31,
      group: group * 13 - 17,
      x: coincident ? 0 : (group % 8) * 300 + Math.sin(id * 1.7) * 70,
      y: coincident ? 0 : Math.floor(group / 8) * 300 + Math.cos(id * 2.3) * 70,
      links: id % 11,
    };
  });
}

function checkCells(nodes: readonly MosaicNode[], layout: Layout, cell = 18): void {
  const occupied = new Map<string, number>();
  const groups = new Map<number, Set<string>>();
  for (let i = 0; i < nodes.length; i++) {
    const extent = layout.size[i];
    const left = layout.x[i] / cell - extent / 2;
    const top = layout.y[i] / cell - extent / 2;
    if (Math.abs(left - Math.round(left)) > 0.0001 || Math.abs(top - Math.round(top)) > 0.0001) {
      throw new Error(`Tile ${i} is off the cell grid`);
    }
    let cells = groups.get(nodes[i].group);
    if (!cells) {
      cells = new Set();
      groups.set(nodes[i].group, cells);
    }
    for (let dy = 0; dy < extent; dy++) {
      for (let dx = 0; dx < extent; dx++) {
        const key = `${Math.round(left) + dx},${Math.round(top) + dy}`;
        if (occupied.has(key)) throw new Error(`Tile ${i} overlaps at ${key}`);
        occupied.set(key, nodes[i].group);
        cells.add(key);
      }
    }
  }

  for (const [group, cells] of groups) {
    const queue = [cells.values().next().value!];
    const visited = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      const [x, y] = queue[i].split(',').map(Number);
      for (const key of [`${x - 1},${y}`, `${x + 1},${y}`, `${x},${y - 1}`, `${x},${y + 1}`]) {
        if (cells.has(key) && !visited.has(key)) {
          visited.add(key);
          queue.push(key);
        }
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const neighbor = occupied.get(`${x + dx},${y + dy}`);
          if (neighbor !== undefined && neighbor !== group) {
            throw new Error(`Groups touch near ${x},${y}`);
          }
        }
      }
    }
    expect(visited.size, `Group ${group} must be contiguous`).toBe(cells.size);
  }
}

function bounds(layout: Layout, cell = 18): [number, number, number, number] {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < layout.x.length; i++) {
    const half = layout.size[i] * cell / 2;
    left = Math.min(left, layout.x[i] - half);
    top = Math.min(top, layout.y[i] - half);
    right = Math.max(right, layout.x[i] + half);
    bottom = Math.max(bottom, layout.y[i] + half);
  }
  return [left, top, right, bottom];
}

describe('mosaicLattice', () => {
  it('returns empty typed arrays for empty input', () => {
    const result = mosaicLattice([]);
    expect(result.x).toEqual(new Float32Array());
    expect(result.y).toEqual(new Float32Array());
    expect(result.size).toEqual(new Uint8Array());
  });

  it('places one node within half a cell of its input position', () => {
    const nodes = [{ id: 99, x: -53, y: 71, group: -8, links: 5 }];
    const result = mosaicLattice(nodes);
    expect(result.size[0]).toBe(1);
    expect(Math.abs(result.x[0] - nodes[0].x)).toBeLessThanOrEqual(9);
    expect(Math.abs(result.y[0] - nodes[0].y)).toBeLessThanOrEqual(9);
    checkCells(nodes, result);
  });

  it('enlarges only the best-linked notes at or above the threshold and centers them on cells', () => {
    const nodes = Array.from({ length: 12 }, (_, id) => ({ id, x: 0, y: 0, group: 0, links: id < 3 ? 5 + id : 1 }));
    const result = mosaicLattice(nodes);
    // Twelve notes earn two hubs: the notes with 7 and 6 links. The one with 5 is below the threshold.
    expect([...result.size]).toEqual([1, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    for (const i of [1, 2]) {
      expect(Math.abs(result.x[i] % 18)).toBe(0);
      expect(Math.abs(result.y[i] % 18)).toBe(0);
    }
    checkCells(nodes, result);
  });

  it('caps hubs per group even when every note is highly linked', () => {
    const nodes = Array.from({ length: 30 }, (_, id) => ({ id, x: 0, y: 0, group: id % 3, links: 20 }));
    const result = mosaicLattice(nodes);
    for (let g = 0; g < 3; g++) {
      const hubs = [...result.size].filter((size, i) => nodes[i].group === g && size === 2);
      expect(hubs.length).toBeLessThanOrEqual(2);
    }
    checkCells(nodes, result);
  });

  it('leaves at least two empty cells between patches and room under each for a caption', () => {
    const nodes = fixture(60, 6, true).map((node) => ({ ...node, links: 2 }));
    const result = mosaicLattice(nodes);
    const box = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < nodes.length; i++) {
      const h = result.size[i] / 2;
      const [l, t, r, b] = box.get(nodes[i].group) ?? [Infinity, Infinity, -Infinity, -Infinity];
      box.set(nodes[i].group, [Math.min(l, result.x[i] / 18 - h), Math.min(t, result.y[i] / 18 - h), Math.max(r, result.x[i] / 18 + h), Math.max(b, result.y[i] / 18 + h)]);
    }
    const boxes = [...box.values()];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const [al, at, ar, ab] = boxes[i];
        const [bl, bt, br, bb] = boxes[j];
        const gapX = Math.max(bl - ar, al - br);
        const gapY = Math.max(bt - ab, at - bb);
        expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('honors custom cells', () => {
    const nodes = fixture(250, 7);
    const result = mosaicLattice(nodes, { cell: 7.5, bigAt: 3 });
    checkCells(nodes, result, 7.5);
    const defaultResult = mosaicLattice(nodes.map(node => ({
      ...node, x: node.x * 18 / 7.5, y: node.y * 18 / 7.5,
    })), { bigAt: 3 });
    expect([...result.x]).toEqual([...defaultResult.x].map(value => value * 7.5 / 18));
    expect([...result.y]).toEqual([...defaultResult.y].map(value => value * 7.5 / 18));
  });

  it('is deterministic and does not mutate the input', () => {
    const nodes = Object.freeze(fixture(1200, 12).map(node => Object.freeze(node)));
    const first = mosaicLattice(nodes);
    const second = mosaicLattice(nodes);
    expect(second).toEqual(first);
    expect(second.x).not.toBe(first.x);
  });

  it('keeps mixed tiles connected and separated when group centroids coincide', () => {
    const nodes = fixture(3000, 40, true);
    checkCells(nodes, mosaicLattice(nodes));
  });

  it('connects every partial block for all small and large tile combinations', () => {
    for (let count = 1; count <= 40; count++) {
      for (let big = 0; big <= count; big++) {
        const nodes = fixture(count, 1);
        for (let i = 0; i < count; i++) nodes[i].links = i < big ? 6 : 0;
        const result = mosaicLattice(nodes);
        expect([...result.size].filter(size => size === 2)).toHaveLength(Math.min(big, 2, Math.floor(count / 6)));
        checkCells(nodes, result);
      }
    }
  });

  it('fills a compact square for one group of mixed tiles', () => {
    const nodes = fixture(1000, 1);
    const result = mosaicLattice(nodes);
    checkCells(nodes, result);
    const [left, top, right, bottom] = bounds(result);
    const width = (right - left) / 18;
    const height = (bottom - top) / 18;
    const area = result.size.reduce((sum, size) => sum + size * size, 0);
    expect(Math.max(width, height) / Math.min(width, height)).toBeLessThan(1.1);
    expect(area / (width * height)).toBeGreaterThan(0.9);
  });


  it('fills every row of a patch except the last, with hubs in a top band', () => {
    for (let count = 2; count <= 60; count++) {
      const nodes = fixture(count, 1);
      for (let i = 0; i < count; i++) nodes[i].links = i < 2 ? 8 : 0;
      const result = mosaicLattice(nodes);
      const [left, top, right, bottom] = bounds(result);
      const width = Math.round((right - left) / 18);
      const height = Math.round((bottom - top) / 18);
      const rows = new Map<number, number>();
      for (let i = 0; i < count; i++) {
        const y0 = Math.round((result.y[i] - result.size[i] * 9 - top) / 18);
        for (let dy = 0; dy < result.size[i]; dy++) rows.set(y0 + dy, (rows.get(y0 + dy) ?? 0) + result.size[i]);
      }
      for (let row = 0; row < height - 1; row++) expect(rows.get(row), `${count} notes, row ${row}`).toBe(width);
      expect(Math.max(width, height) / Math.min(width, height)).toBeLessThanOrEqual(2);
    }
  });

  it('keeps unobstructed patches near their input centroids', () => {
    for (const [x, y] of [[-1800, 3600], [27000, -54000], [0, 0]]) {
      const nodes = fixture(256, 1).map(node => ({ ...node, x, y }));
      const result = mosaicLattice(nodes);
      const [left, top, right, bottom] = bounds(result);
      expect(Math.abs((left + right) / 2 - x)).toBeLessThanOrEqual(9);
      expect(Math.abs((top + bottom) / 2 - y)).toBeLessThanOrEqual(9);
    }
    const distant = fixture(400, 4).map(node => ({ ...node, x: node.group * 180000, y: 0 }));
    const result = mosaicLattice(distant);
    checkCells(distant, result);
    for (let i = 0; i < distant.length; i++) {
      expect(Math.abs(result.x[i] - distant[i].x)).toBeLessThan(200);
    }
  });

  it('preserves local neighborhoods in a regular input grid with mixed sizes', () => {
    const nodes = Array.from({ length: 1024 }, (_, id) => ({
      id, group: 0, x: id % 32, y: Math.floor(id / 32), links: id % 3 === 0 ? 6 : 0,
    }));
    const result = mosaicLattice(nodes);
    let distance = 0;
    let neighbors = 0;
    for (let i = 0; i < nodes.length; i++) {
      for (const next of [i % 32 < 31 ? i + 1 : -1, i + 32 < nodes.length ? i + 32 : -1]) {
        if (next < 0) continue;
        distance += Math.hypot(result.x[next] - result.x[i], result.y[next] - result.y[i]);
        neighbors++;
      }
    }
    expect(distance / neighbors / 18).toBeLessThan(5);
    checkCells(nodes, result);
  });

  it('rejects cell sizes that cannot define a lattice', () => {
    for (const cell of [0, -1, NaN, Infinity]) {
      expect(() => mosaicLattice(fixture(1, 1), { cell })).toThrow(RangeError);
    }
  });

  it('lays out 25,000 nodes in 40 groups in under one second', () => {
    const nodes = fixture(25000, 40, true);
    const start = performance.now();
    const result = mosaicLattice(nodes);
    const elapsed = performance.now() - start;
    console.info(`Mosaic lattice: 25,000 nodes in ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(budgetMs(1000));
    expect(result.x).toHaveLength(nodes.length);
    checkCells(nodes, result);
  });
});
