import { describe, expect, it } from 'vitest';
import {
  addTab, allTabs, goBackHistory, goForwardHistory, group, groups, moveTab, parseLayout, pruneTabs, pushHistory,
  removeTab, splitWithTab, type LayoutNode, type SplitNode,
} from '@/ui/workspace/layout';
import { localFuzzy } from '@/ui/primitives/fuzzy';
import { hexToHsl } from '@/ui/appearance';

const g = (id: string, tabs: string[], active = tabs[0] ?? null) => group(tabs, active, id);

describe('layout tree', () => {
  it('adds and removes tabs, activating the right neighbor', () => {
    let root: LayoutNode = g('a', ['t1', 't2', 't3'], 't2');
    root = removeTab(root, 't2');
    expect(root).toMatchObject({ kind: 'group', tabs: ['t1', 't3'], active: 't3' });
    root = addTab(root, 'a', 't4', 1);
    expect(root).toMatchObject({ tabs: ['t1', 't4', 't3'], active: 't4' });
  });

  it('keeps the last group even when its last tab closes', () => {
    const root = removeTab(g('a', ['t1']), 't1');
    expect(root).toMatchObject({ kind: 'group', id: 'a', tabs: [], active: null });
  });

  it('splits a group and collapses the split when one side empties', () => {
    const { root, groupId } = splitWithTab(g('a', ['t1', 't2']), 'a', 'right', 't2');
    expect(root.kind).toBe('split');
    const split = root as SplitNode;
    expect(split.dir).toBe('row');
    expect(split.sizes).toEqual([0.5, 0.5]);
    expect(groups(root).map((x) => x.tabs)).toEqual([['t1'], ['t2']]);
    const back = removeTab(root, 't2');
    expect(back).toMatchObject({ kind: 'group', id: 'a', tabs: ['t1'] });
    expect(groupId).not.toBe('a');
  });

  it('flattens same-direction splits into siblings', () => {
    let r = splitWithTab(g('a', ['t1', 't2', 't3']), 'a', 'right', 't2').root;
    r = splitWithTab(r, 'a', 'right', 't3').root;
    const split = r as SplitNode;
    expect(split.children).toHaveLength(3);
    expect(split.sizes.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
  });

  it('splitting a group with its only tab is a no-op', () => {
    const root = g('a', ['t1']);
    expect(splitWithTab(root, 'a', 'bottom', 't1').root).toBe(root);
  });

  it('moves tabs within and across groups', () => {
    let r = splitWithTab(g('a', ['t1', 't2', 't3']), 'a', 'bottom', 't3').root;
    const other = groups(r)[1].id;
    r = moveTab(r, 't1', other, 0);
    expect(groups(r).map((x) => x.tabs)).toEqual([['t2'], ['t1', 't3']]);
    r = moveTab(r, 't1', other, 2);
    expect(groups(r)[1].tabs).toEqual(['t3', 't1']);
    r = moveTab(r, 't2', other);
    expect(r).toMatchObject({ kind: 'group', tabs: ['t3', 't1', 't2'] });
  });

  it('parses saved layouts defensively and prunes unknown tabs', () => {
    const raw = { kind: 'split', id: 's', dir: 'row', sizes: [0.3, 'x'], children: [{ kind: 'group', id: 'a', tabs: ['t1', 5], active: 'nope' }, { kind: 'bogus' }] };
    const parsed = parseLayout(raw)!;
    expect(parsed).toMatchObject({ kind: 'group', id: 'a', tabs: ['t1'], active: 't1' });
    expect(parseLayout(null)).toBeNull();
    const pruned = pruneTabs(splitWithTab(g('a', ['t1', 't2']), 'a', 'right', 't2').root, new Set(['t2']));
    expect(allTabs(pruned)).toEqual(['t2']);
  });
});

describe('tab history', () => {
  it('walks back and forward', () => {
    const a = { type: 'markdown', file: 'a.md' };
    const b = { type: 'markdown', file: 'b.md' };
    const c = { type: 'markdown', file: 'c.md' };
    let h = pushHistory({ back: [], forward: [] }, a);
    h = pushHistory(h, b);
    const back = goBackHistory(h, c)!;
    expect(back.state).toEqual(b);
    const fwd = goForwardHistory(back.history, back.state)!;
    expect(fwd.state).toEqual(c);
    expect(goForwardHistory(fwd.history, c)).toBeNull();
  });
});

describe('local fuzzy matcher', () => {
  it('matches subsequences and reports ranges', () => {
    const m = localFuzzy('dn', 'Daily notes')!;
    expect(m).not.toBeNull();
    expect(m.ranges).toEqual([[0, 1], [6, 7]]);
    expect(localFuzzy('xyz', 'Daily notes')).toBeNull();
  });

  it('ranks contiguous and word-start hits higher', () => {
    const a = localFuzzy('note', 'Daily notes')!.score;
    const b = localFuzzy('note', 'xnxoxtxe')!.score;
    expect(a).toBeGreaterThan(b);
  });
});

describe('accent color conversion', () => {
  it('converts hex to hsl', () => {
    expect(hexToHsl('#ff0000')).toEqual([0, 100, 50]);
    expect(hexToHsl('#fff')).toEqual([0, 0, 100]);
    expect(hexToHsl('nope')).toBeNull();
  });
});
