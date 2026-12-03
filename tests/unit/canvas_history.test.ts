import { describe, expect, it } from 'vitest';
import { History } from '@/features/canvas/history';

describe('canvas history', () => {
  it('undoes and redoes snapshots', () => {
    const h = new History<number>();
    let s = 0;
    for (const next of [1, 2, 3]) {
      h.record(s);
      s = next;
    }
    s = h.undo(s)!;
    expect(s).toBe(2);
    s = h.undo(s)!;
    expect(s).toBe(1);
    s = h.redo(s)!;
    expect(s).toBe(2);
    h.record(s);
    s = 9;
    expect(h.canRedo()).toBe(false);
    expect(h.undo(s)).toBe(2);
  });

  it('coalesces keyed changes inside the window', () => {
    let t = 0;
    const h = new History<string>(100, 1000, () => t);
    h.record('a', 'type');
    t = 500;
    h.record('ab', 'type');
    t = 2000;
    h.record('abc', 'type');
    expect(h.undo('abcd')).toBe('abc');
    expect(h.undo('abc')).toBe('a');
    expect(h.undo('a')).toBeUndefined();
  });

  it('caps its length', () => {
    const h = new History<number>(3);
    for (let i = 0; i < 10; i++) h.record(i);
    expect([h.undo(10), h.undo(9), h.undo(8), h.undo(7)]).toEqual([9, 8, 7, undefined]);
  });
});
