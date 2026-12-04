import { describe, expect, it } from 'vitest';
import { placeCaptions, type CaptionAnchor } from '@/features/graph/captionLayout';
import { NodeScreenGrid } from '@/features/graph/nodeScreenGrid';

const anchor = (text: string, x: number, y: number, dx = 1, dy = 0, below = false): CaptionAnchor => ({ text, x, y, dx, dy, w: 80, h: 16, below });

describe('placeCaptions', () => {
  it('keeps every caption inside the canvas with the margin', () => {
    const out = placeCaptions([anchor('Left', 2, 2, -1, 0), anchor('Right', 598, 398, 1, 0), anchor('Below', 300, 398, 0, 0, true)], 600, 400, 10);
    expect(out).toHaveLength(3);
    for (const c of out) {
      expect(c.box.x0).toBeGreaterThanOrEqual(10);
      expect(c.box.y0).toBeGreaterThanOrEqual(10);
      expect(c.box.x1).toBeLessThanOrEqual(590);
      expect(c.box.y1).toBeLessThanOrEqual(390);
    }
  });

  it('moves a caption that would land on an earlier one', () => {
    const [a, b] = placeCaptions([anchor('A', 300, 200), anchor('B', 300, 200)], 600, 400);
    const apart = a.box.x1 <= b.box.x0 || b.box.x1 <= a.box.x0 || a.box.y1 <= b.box.y0 || b.box.y1 <= a.box.y0;
    expect(apart).toBe(true);
  });

  it('drops anchors far outside the canvas', () => {
    expect(placeCaptions([anchor('Gone', 900, 200)], 600, 400)).toHaveLength(0);
  });

  it('hangs mosaic captions below the anchor, centered', () => {
    const [c] = placeCaptions([anchor('Patch', 300, 100, 0, 0, true)], 600, 400);
    expect(c.align).toBe('center');
    expect(c.box.y0).toBe(100);
    expect((c.box.x0 + c.box.x1) / 2).toBe(300);
  });
});

describe('NodeScreenGrid', () => {
  it('counts nodes whose circle touches the box', () => {
    const g = new NodeScreenGrid(32);
    g.add(100, 100, 5);
    g.add(300, 300, 5);
    g.add(103, 95, 20);
    expect(g.count(90, 90, 110, 110)).toBe(2);
    expect(g.count(104, 104, 106, 106)).toBe(2);
    expect(g.count(200, 200, 220, 220)).toBe(0);
    expect(g.count(296, 296, 310, 310)).toBe(1);
  });
});
