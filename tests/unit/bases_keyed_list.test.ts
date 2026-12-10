import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { keyedList } from '../../src/features/bases/keyed';

type Row = { path: string; value: number };

function setup(initial: Row[]) {
  const [rows, setRows] = createSignal(initial);
  const [hold, setHold] = createSignal(false);
  let dispose!: () => void;
  const list = createRoot((d) => {
    dispose = d;
    return keyedList(rows, (row) => row.path, hold);
  });
  const view = () => list().map((h) => [h.key, h.item().value]);
  return { list, setRows, setHold, view, dispose };
}

describe('keyedList', () => {
  it('keeps one handle per key while the items behind it are rebuilt', () => {
    const t = setup([{ path: 'a', value: 1 }, { path: 'b', value: 2 }]);
    const [a, b] = t.list();
    t.setRows([{ path: 'b', value: 20 }, { path: 'a', value: 10 }, { path: 'c', value: 3 }]);
    const next = t.list();
    expect(next[0]).toBe(b);
    expect(next[1]).toBe(a);
    expect(t.view()).toEqual([['b', 20], ['a', 10], ['c', 3]]);
    t.setRows([{ path: 'c', value: 4 }]);
    expect(t.view()).toEqual([['c', 4]]);
    expect(t.list()[0]).toBe(next[2]);
    t.dispose();
  });

  it('keeps the previous order while held and takes the list order again after', () => {
    const t = setup([{ path: 'a', value: 1 }, { path: 'b', value: 2 }]);
    t.setHold(true);
    t.setRows([{ path: 'c', value: 3 }, { path: 'b', value: 20 }, { path: 'a', value: 10 }]);
    expect(t.view()).toEqual([['a', 10], ['b', 20], ['c', 3]]);
    t.setHold(false);
    expect(t.view()).toEqual([['c', 3], ['b', 20], ['a', 10]]);
    t.dispose();
  });

  it('gives a repeated key an occurrence suffix so every entry renders', () => {
    const t = setup([{ path: 'a', value: 1 }, { path: 'b', value: 2 }, { path: 'a', value: 3 }]);
    expect(t.view()).toEqual([['a', 1], ['b', 2], ['a#2', 3]]);
    const [first, , second] = t.list();
    t.setRows([{ path: 'a', value: 10 }, { path: 'b', value: 20 }, { path: 'a', value: 30 }]);
    expect(t.list()[0]).toBe(first);
    expect(t.list()[2]).toBe(second);
    expect(t.view()).toEqual([['a', 10], ['b', 20], ['a#2', 30]]);
    t.dispose();
  });
});
