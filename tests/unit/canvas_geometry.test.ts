import { describe, expect, it } from 'vitest';
import {
  align, anchor, arrowHead, autoSides, distribute, edgeGeometry, hitTest, marqueeSelect, nearestSide, nodesInGroup, snapRect, SpatialIndex,
} from '@/features/canvas/geometry';
import type { CanvasNode } from '@/features/canvas/model';

const node = (id: string, x: number, y: number, width = 100, height = 50, type = 'text'): CanvasNode => ({ id, type, x, y, width, height });

describe('canvas geometry', () => {
  it('computes side anchors', () => {
    const r = node('a', 0, 0, 100, 50);
    expect(anchor(r, 'top')).toEqual({ x: 50, y: 0 });
    expect(anchor(r, 'right')).toEqual({ x: 100, y: 25 });
    expect(anchor(r, 'bottom')).toEqual({ x: 50, y: 50 });
    expect(anchor(r, 'left')).toEqual({ x: 0, y: 25 });
  });

  it('picks facing sides automatically', () => {
    expect(autoSides(node('a', 0, 0), node('b', 300, 10))).toEqual(['right', 'left']);
    expect(autoSides(node('a', 0, 0), node('b', -300, 10))).toEqual(['left', 'right']);
    expect(autoSides(node('a', 0, 0), node('b', 10, 300))).toEqual(['bottom', 'top']);
    expect(autoSides(node('a', 0, 0), node('b', 10, -300))).toEqual(['top', 'bottom']);
    expect(nearestSide(node('a', 0, 0), { x: 98, y: 20 })).toBe('right');
  });

  it('builds bezier edges whose tangents leave along side normals', () => {
    const g = edgeGeometry({ x: 0, y: 0 }, 'right', { x: 200, y: 0 }, 'left');
    expect(g.d.startsWith('M0,0 C')).toBe(true);
    expect(g.mid).toEqual({ x: 100, y: 0 });
    expect(g.endDir.x).toBeCloseTo(1);
    expect(g.startDir.x).toBeCloseTo(-1);
    expect(arrowHead({ x: 10, y: 0 }, { x: 1, y: 0 }, 10)).toBe('10,0 0,5 0,-5');
  });

  it('hit tests cards above groups', () => {
    const nodes = [node('g', 0, 0, 500, 500, 'group'), node('a', 10, 10), node('b', 50, 20)];
    expect(hitTest(nodes, { x: 60, y: 30 })?.id).toBe('b');
    expect(hitTest(nodes, { x: 20, y: 15 })?.id).toBe('a');
    expect(hitTest(nodes, { x: 400, y: 400 })?.id).toBe('g');
    expect(hitTest(nodes, { x: 900, y: 0 })).toBeNull();
  });

  it('selects by marquee and finds group members', () => {
    const nodes = [node('g', 0, 0, 500, 500, 'group'), node('a', 10, 10), node('b', 600, 20)];
    expect(marqueeSelect(nodes, { x: 50, y: 0, width: 600, height: 40 })).toEqual(['a', 'b']);
    expect(marqueeSelect(nodes, { x: -10, y: -10, width: 520, height: 520 })).toEqual(['g', 'a']);
    expect(nodesInGroup(nodes, nodes[0])).toEqual(['a']);
  });

  it('snaps to other nodes with a guide, else to the grid', () => {
    const others = [node('o', 0, 0, 100, 100)];
    const s = snapRect({ x: 104, y: 300, width: 100, height: 50 }, others, { grid: 20, threshold: 6 });
    expect(s.dx).toBe(-4);
    expect(s.guides).toEqual([{ axis: 'x', pos: 100, from: 0, to: 350 }]);
    expect(s.dy).toBe(0);
    const g = snapRect({ x: 33, y: 47, width: 10, height: 10 }, [], { grid: 20, threshold: 6 });
    expect([g.dx, g.dy]).toEqual([7, -7]);
  });

  it('aligns and distributes', () => {
    const rs = [node('a', 0, 0, 10, 10), node('b', 50, 30, 20, 10), node('c', 200, 5, 10, 10)];
    expect(align(rs, 'top').get('b')).toEqual({ x: 50, y: 0 });
    expect(align(rs, 'right').get('a')).toEqual({ x: 200, y: 0 });
    const d = distribute(rs, 'h');
    expect(d.get('a')!.x).toBe(0);
    expect(d.get('b')!.x).toBe(95);
    expect(d.get('c')!.x).toBe(200);
  });

  it('spatial index matches brute force', () => {
    const rs = Array.from({ length: 2000 }, (_, i) => node(String(i), (i * 7919) % 20000, (i * 104729) % 15000, 200 + (i % 5) * 40, 120));
    rs.push(node('big', -50000, -50000, 100000, 100000, 'group'));
    const idx = new SpatialIndex(rs);
    const view = { x: 3000, y: 4000, width: 1600, height: 900 };
    const brute = rs.map((r, i) => [r, i] as const).filter(([r]) => r.x < view.x + view.width && r.x + r.width > view.x && r.y < view.y + view.height && r.y + r.height > view.y).map(([, i]) => i);
    expect(idx.query(view)).toEqual(brute);
  });
});
