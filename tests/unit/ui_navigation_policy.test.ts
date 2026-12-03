import { describe, expect, it } from 'vitest';
import { planOpen, type NavLeaf, type NavPrefs } from '@/ui/workspace/navigationPolicy';

const prefs = (over: Partial<NavPrefs> = {}): NavPrefs => ({ reuseOpenTab: true, ...over });
const leaf = (id: string, file?: string, type = 'markdown'): NavLeaf => ({ id, file, type });
const A = leaf('a', 'A.md');
const B = leaf('b', 'B.md');

describe('planOpen', () => {
  it('opens in the current tab by default', () => {
    expect(planOpen('C.md', 'markdown', undefined, prefs(), A, [A, B])).toEqual({ kind: 'open', target: 'current', focus: undefined });
  });

  it('focuses a tab that already shows the note', () => {
    expect(planOpen('B.md', 'markdown', undefined, prefs(), A, [A, B])).toEqual({ kind: 'reuse', leafId: 'b' });
    expect(planOpen('B.md', 'markdown', { origin: 'link', target: 'current' }, prefs(), A, [A, B])).toEqual({ kind: 'reuse', leafId: 'b' });
  });

  it('prefers the active tab when it shows the note', () => {
    const dup = leaf('c', 'A.md');
    expect(planOpen('A.md', 'markdown', undefined, prefs(), A, [dup, A])).toEqual({ kind: 'reuse', leafId: 'a' });
  });

  it('keeps the active tab for its own note even with reuse off, but opens a duplicate elsewhere', () => {
    const off = prefs({ reuseOpenTab: false });
    expect(planOpen('A.md', 'markdown', undefined, off, A, [A, B])).toEqual({ kind: 'reuse', leafId: 'a' });
    expect(planOpen('B.md', 'markdown', undefined, off, A, [A, B])).toEqual({ kind: 'open', target: 'current', focus: undefined });
  });

  it('does not reuse a tab that shows the file in another view type', () => {
    expect(planOpen('B.md', 'other', undefined, prefs(), A, [A, B])).toEqual({ kind: 'open', target: 'current', focus: undefined });
  });

  it('applies the link setting to plain link clicks only', () => {
    const p = prefs({ openLinksIn: 'tab', openExplorerIn: 'current' });
    expect(planOpen('C.md', 'markdown', { origin: 'link' }, p, A, [A])).toEqual({ kind: 'open', target: 'tab', focus: true });
    expect(planOpen('C.md', 'markdown', { origin: 'explorer' }, p, A, [A])).toEqual({ kind: 'open', target: 'current', focus: undefined });
    expect(planOpen('C.md', 'markdown', undefined, p, A, [A])).toEqual({ kind: 'open', target: 'current', focus: undefined });
  });

  it('applies the explorer setting to explorer clicks', () => {
    const p = prefs({ openExplorerIn: 'tab-background' });
    expect(planOpen('C.md', 'markdown', { origin: 'explorer' }, p, A, [A])).toEqual({ kind: 'open', target: 'tab', focus: false });
  });

  it('opens a background tab without focus unless the caller asked for focus', () => {
    const p = prefs({ openLinksIn: 'tab-background' });
    expect(planOpen('C.md', 'markdown', { origin: 'link' }, p, A, [A])).toEqual({ kind: 'open', target: 'tab', focus: false });
    expect(planOpen('C.md', 'markdown', { origin: 'link', focus: true }, p, A, [A])).toEqual({ kind: 'open', target: 'tab', focus: true });
  });

  it('lets an explicit target win over every setting and over reuse', () => {
    const p = prefs({ openLinksIn: 'current', openExplorerIn: 'current' });
    expect(planOpen('B.md', 'markdown', { target: 'tab', origin: 'link' }, p, A, [A, B])).toEqual({ kind: 'open', target: 'tab', focus: undefined });
    expect(planOpen('B.md', 'markdown', { target: 'split-right' }, p, A, [A, B])).toEqual({ kind: 'open', target: 'split-right', focus: undefined });
    expect(planOpen('B.md', 'markdown', { target: 'tab', focus: false }, p, A, [A, B])).toEqual({ kind: 'open', target: 'tab', focus: false });
  });

  it('reuses a tab before applying a new-tab setting', () => {
    const p = prefs({ openLinksIn: 'tab' });
    expect(planOpen('B.md', 'markdown', { origin: 'link' }, p, A, [A, B])).toEqual({ kind: 'reuse', leafId: 'b' });
  });

  it('opens a new tab for a note shown elsewhere when reuse is off', () => {
    const p = prefs({ openLinksIn: 'tab', reuseOpenTab: false });
    expect(planOpen('B.md', 'markdown', { origin: 'link' }, p, A, [A, B])).toEqual({ kind: 'open', target: 'tab', focus: true });
  });
});
