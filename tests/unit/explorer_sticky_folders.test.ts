import { describe, expect, it } from 'vitest';
import { buildStickyModel, computeStickyStack, MAX_STICKY } from '@/features/core/stickyFolders';
import { budgetMs } from '../timingBudget';

const H = 26;
const PAD = 4;
const at = (row: number, frac = 0) => PAD + row * H + frac * H;

/**
 * a(0) / a1(1) / a1x(2) a1y(2) / a2(1) / b(0) / b1(1)
 * indexes: 0 a, 1 a1, 2 a1x, 3 a1y, 4 a2, 5 b, 6 b1
 */
const model = buildStickyModel([0, 1, 2, 2, 1, 0, 1]);
const idx = (s: ReturnType<typeof computeStickyStack>) => s.map((x) => x.index);

describe('buildStickyModel', () => {
  it('records parents and subtree ends', () => {
    expect([...model.parent]).toEqual([-1, 0, 1, 1, 0, -1, 5]);
    expect([...model.end]).toEqual([4, 3, 2, 3, 4, 6, 6]);
  });
  it('handles an empty list', () => {
    expect(buildStickyModel([]).depth.length).toBe(0);
  });
});

describe('computeStickyStack', () => {
  it('is empty at the top and for flat lists', () => {
    expect(computeStickyStack(model, 0, H, PAD)).toEqual([]);
    expect(computeStickyStack(buildStickyModel([0, 0, 0]), at(2), H, PAD)).toEqual([]);
  });
  it('pins every expanded ancestor in order', () => {
    expect(idx(computeStickyStack(model, at(2), H, PAD))).toEqual([0, 1]);
    expect(computeStickyStack(model, at(2), H, PAD).map((x) => x.top)).toEqual([0, H]);
  });
  it('pins only the outer folder once the inner one has ended', () => {
    expect(idx(computeStickyStack(model, at(4), H, PAD))).toEqual([0]);
  });
  it('pushes the stack out when the last child of nested folders scrolls under it', () => {
    // 0 a / 1 a1 / 2 x / 3 y / 4 b: a and a1 both end at row 3.
    const m = buildStickyModel([0, 1, 2, 2, 0, 0]);
    expect(computeStickyStack(m, at(2), H, PAD).map((x) => [x.index, x.top])).toEqual([[0, 0], [1, H]]);
    // Row 4 rises under the stack: both rows slide up together and never overlap.
    let prevBottom = 2 * H;
    for (let y = at(2); y <= at(4); y += 1) {
      const s = computeStickyStack(m, y, H, PAD);
      for (let i = 1; i < s.length; i++) expect(s[i].top - s[i - 1].top).toBeGreaterThanOrEqual(H);
      const bottom = s.length ? s[s.length - 1].top + H : 0;
      expect(bottom).toBeLessThanOrEqual(prevBottom);
      expect(prevBottom - bottom).toBeLessThanOrEqual(1);
      prevBottom = bottom;
    }
    expect(computeStickyStack(m, at(4), H, PAD)).toEqual([]);
  });
  it('shows the next folder once the previous one has left', () => {
    expect(idx(computeStickyStack(model, at(6), H, PAD))).toEqual([5]);
  });
  it('caps the stack and keeps the innermost levels', () => {
    const depths = Array.from({ length: 12 }, (_, i) => i).concat(Array<number>(40).fill(12));
    const m = buildStickyModel(depths);
    const s = computeStickyStack(m, at(13), H, PAD);
    expect(s).toHaveLength(MAX_STICKY);
    expect(s.map((x) => x.top)).toEqual(Array.from({ length: MAX_STICKY }, (_, j) => j * H));
    expect(Math.min(...idx(s))).toBeGreaterThan(0);
    expect(idx(s)).toEqual([...idx(s)].sort((a, b) => a - b));
  });
  it('shows nothing when scrolled far past the end', () => {
    expect(computeStickyStack(model, at(100), H, PAD)).toEqual([]);
  });
  it('costs the same on 10,000 rows as on a handful', () => {
    const depths = Array.from({ length: 10_000 }, (_, i) => (i % 100 === 0 ? 0 : i % 100 < 10 ? 1 : 2));
    const m = buildStickyModel(depths);
    const t = performance.now();
    for (let i = 0; i < 20_000; i++) computeStickyStack(m, at((i * 7) % 10_000, (i % 10) / 10), H, PAD);
    expect((performance.now() - t) / 20_000).toBeLessThan(budgetMs(0.05));
  });
});
