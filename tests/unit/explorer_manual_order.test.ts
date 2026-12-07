import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExplorerOrder, placeNames, sortManual, stepNames } from '@/core/explorerOrder';
import { MemoryFS } from '@/core/fs/memory';
import { EXPLORER_ORDER_FILE } from '@/core/settings';
import { budgetMs } from '../timingBudget';

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const items = (...names: string[]) => names.map((name) => ({ name }));
const names = (list: { name: string }[]) => list.map((i) => i.name);

describe('sortManual', () => {
  it('puts listed names first in stored order and the rest after, by the fallback', () => {
    expect(names(sortManual(items('a', 'b', 'c', 'd'), ['c', 'a'], byName))).toEqual(['c', 'a', 'b', 'd']);
  });

  it('puts unlisted names first when new items go on top', () => {
    expect(names(sortManual(items('a', 'b', 'c', 'd'), ['c', 'a'], byName, true))).toEqual(['b', 'd', 'c', 'a']);
  });

  it('ignores listed names that no longer exist and uses the fallback without an order', () => {
    expect(names(sortManual(items('b', 'a'), ['gone', 'b'], byName))).toEqual(['b', 'a']);
    expect(names(sortManual(items('b', 'a'), undefined, byName))).toEqual(['a', 'b']);
  });
});

describe('sortManual at scale', () => {
  it('sorts a 10,000-item folder with a stored order in well under a frame budget per rebuild', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ name: `n${String(i).padStart(5, '0')}.md` }));
    const stored = many.slice(0, 5000).map((m) => m.name).reverse();
    const t = performance.now();
    const out = sortManual(many, stored, (a, b) => (a.name < b.name ? -1 : 1));
    expect(performance.now() - t).toBeLessThan(budgetMs(150));
    expect(out[0].name).toBe(stored[0]);
    expect(out[5000].name).toBe('n05000.md');
  });
});

describe('placeNames', () => {
  const list = ['a', 'b', 'c', 'd'];
  it('inserts before or after an anchor', () => {
    expect(placeNames(list, ['d'], 'b')).toEqual(['a', 'd', 'b', 'c']);
    expect(placeNames(list, ['a'], 'c', 'after')).toEqual(['b', 'c', 'a', 'd']);
  });
  it('appends when there is no anchor and keeps a block in order', () => {
    expect(placeNames(list, ['b', 'a'], null)).toEqual(['c', 'd', 'b', 'a']);
  });
  it('does nothing when the anchor is one of the moved names', () => {
    expect(placeNames(list, ['b'], 'b')).toEqual(list);
  });
  it('adds names that were not listed yet', () => {
    expect(placeNames(['a'], ['z'], 'a')).toEqual(['z', 'a']);
  });
});

describe('stepNames', () => {
  it('moves one item and stops at the edges', () => {
    expect(stepNames(['a', 'b', 'c'], new Set(['b']), -1)).toEqual(['b', 'a', 'c']);
    expect(stepNames(['a', 'b', 'c'], new Set(['a']), -1)).toEqual(['a', 'b', 'c']);
    expect(stepNames(['a', 'b', 'c'], new Set(['c']), 1)).toEqual(['a', 'b', 'c']);
  });
  it('moves a selected block together', () => {
    expect(stepNames(['a', 'b', 'c', 'd'], new Set(['b', 'c']), 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(stepNames(['a', 'b', 'c', 'd'], new Set(['b', 'c']), -1)).toEqual(['b', 'c', 'a', 'd']);
  });
  it('moves separate selected items each one place', () => {
    expect(stepNames(['a', 'b', 'c', 'd'], new Set(['b', 'd']), -1)).toEqual(['b', 'a', 'd', 'c']);
  });
});

describe('ExplorerOrder', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (files: Record<string, string> = {}) => {
    const fs = new MemoryFS('t', files);
    return { fs, order: new ExplorerOrder(fs) };
  };
  const saved = async (fs: MemoryFS) => JSON.parse(await fs.readText(EXPLORER_ORDER_FILE));

  it('writes nothing until the order changes, then once after the debounce', async () => {
    const { fs, order } = make();
    await order.load();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await fs.stat(EXPLORER_ORDER_FILE)).toBeNull();
    order.set('', ['b', 'a']);
    order.set('', ['b', 'a', 'c']);
    expect(await fs.stat(EXPLORER_ORDER_FILE)).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(await saved(fs)).toEqual({ '': ['b', 'a', 'c'] });
  });

  it('does not write when the same order is set again', async () => {
    const { fs, order } = make();
    order.set('x', ['a', 'b']);
    await order.flush();
    const first = (await fs.stat(EXPLORER_ORDER_FILE))!.mtime;
    await vi.advanceTimersByTimeAsync(50);
    order.set('x', ['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await fs.stat(EXPLORER_ORDER_FILE))!.mtime).toBe(first);
  });

  it('loads a stored file and ignores malformed entries', async () => {
    const { order } = make({ [EXPLORER_ORDER_FILE]: JSON.stringify({ '': ['b', 'a', 'a', 3], x: 'nope' }) });
    await order.load();
    expect(order.get('')).toEqual(['b', 'a']);
    expect(order.has('x')).toBe(false);
  });

  it('survives a corrupt file', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { order } = make({ [EXPLORER_ORDER_FILE]: '{nope' });
    await order.load();
    expect(order.get('')).toBeUndefined();
    warn.mockRestore();
  });

  it('follows a rename in the same folder at the same position', () => {
    const { order } = make();
    order.set('f', ['a', 'b', 'c']);
    order.rename('f/b', 'f/z');
    expect(order.get('f')).toEqual(['a', 'z', 'c']);
  });

  it('removes a moved name from its old folder', () => {
    const { order } = make();
    order.set('f', ['a', 'b']);
    order.set('g', ['x']);
    order.rename('f/a', 'g/a');
    expect(order.get('f')).toEqual(['b']);
    expect(order.get('g')).toEqual(['x']);
  });

  it('re-keys a renamed folder and its subfolders, and the parent list', () => {
    const { order } = make();
    order.set('', ['p', 'q']);
    order.set('p', ['b', 'a']);
    order.set('p/sub', ['y', 'x']);
    order.rename('p', 'r');
    expect(order.get('')).toEqual(['r', 'q']);
    expect(order.get('r')).toEqual(['b', 'a']);
    expect(order.get('r/sub')).toEqual(['y', 'x']);
    expect(order.has('p')).toBe(false);
    // The per-file events that follow a folder move change nothing.
    order.rename('p/sub', 'r/sub');
    order.rename('p/b', 'r/b');
    expect(order.get('r')).toEqual(['b', 'a']);
  });

  it('forgets deleted names, folders and everything below them', () => {
    const { order } = make();
    order.set('', ['p', 'q']);
    order.set('p', ['a']);
    order.set('p/sub', ['x']);
    order.remove('p/sub');
    expect(order.has('p/sub')).toBe(false);
    order.remove('p');
    expect(order.has('p')).toBe(false);
    expect(order.get('')).toEqual(['q']);
  });

  it('drops a list that becomes empty and resets a folder', () => {
    const { order } = make();
    order.set('f', ['a']);
    order.remove('f/a');
    expect(order.has('f')).toBe(false);
    order.set('g', ['a', 'b']);
    order.reset('g');
    expect(order.has('g')).toBe(false);
  });

  it('notifies listeners with the changed folders', () => {
    const { order } = make();
    const seen: string[][] = [];
    order.onChange((f) => seen.push(f));
    order.set('f', ['a']);
    order.remove('f/a');
    expect(seen).toEqual([['f'], ['f']]);
  });
});
