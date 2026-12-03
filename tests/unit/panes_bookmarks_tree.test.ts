import { describe, expect, it } from 'vitest';
import {
  addItem, bookmarkTitle, findByTarget, locate, moveItem, nudgeItem, parseBookmarks, removeItem, renamePaths, serializeBookmarks,
  updateItem, visibleBookmarks, type BookmarkItem,
} from '@/features/panes/bookmarks/tree';

function sample(): BookmarkItem[] {
  return [
    { id: 'a', type: 'file', path: 'A.md' },
    { id: 'g', type: 'group', title: 'Group', items: [{ id: 'b', type: 'file', path: 'B.md' }, { id: 'h', type: 'group', title: 'Inner', items: [{ id: 'c', type: 'search', query: 'tag:#x' }] }] },
    { id: 'd', type: 'folder', path: 'Dir' },
  ];
}
const ids = (l: BookmarkItem[]): string[] => l.map((i) => i.id);

describe('parse and serialize', () => {
  it('assigns ids, drops unknown kinds and keeps unknown fields', () => {
    const f = parseBookmarks(JSON.stringify({ extra: 1, items: [{ type: 'file', path: 'A.md', color: 'red' }, { type: 'bogus' }, { type: 'group', items: [{ type: 'url', url: 'https://x.y' }] }] }));
    expect(f.items).toHaveLength(2);
    expect(f.items[0].id).toBeTruthy();
    expect(f.items[0].color).toBe('red');
    expect(f.items[1].items![0].url).toBe('https://x.y');
    expect(JSON.parse(serializeBookmarks(f)).extra).toBe(1);
  });

  it('survives invalid input', () => {
    expect(parseBookmarks('{nope').items).toEqual([]);
    expect(parseBookmarks(null).items).toEqual([]);
    expect(parseBookmarks('[]').items).toEqual([]);
  });
});

describe('tree operations', () => {
  it('adds to the top level and into groups without mutating the input', () => {
    const base = sample();
    const next = addItem(base, { type: 'url', url: 'https://x.y' }, 'h');
    expect(locate(next, 'h')!.item.items).toHaveLength(2);
    expect(locate(base, 'h')!.item.items).toHaveLength(1);
    expect(addItem(base, { type: 'group', title: 'New' }).at(-1)!.items).toEqual([]);
  });

  it('removes nested items and a group with its children', () => {
    expect(locate(removeItem(sample(), 'c'), 'c')).toBeNull();
    const r = removeItem(sample(), 'g');
    expect(ids(r)).toEqual(['a', 'd']);
    expect(locate(r, 'b')).toBeNull();
  });

  it('moves before, after and inside', () => {
    expect(ids(moveItem(sample(), 'd', 'a', 'before'))).toEqual(['d', 'a', 'g']);
    expect(ids(moveItem(sample(), 'a', 'd', 'after'))).toEqual(['g', 'd', 'a']);
    const inside = moveItem(sample(), 'a', 'h', 'inside');
    expect(locate(inside, 'a')!.parentGroup!.id).toBe('h');
    expect(ids(inside)).toEqual(['g', 'd']);
  });

  it('treats a drop inside a non-group as after', () => {
    expect(ids(moveItem(sample(), 'd', 'a', 'inside'))).toEqual(['a', 'd', 'g']);
  });

  it('refuses to move a group into its own subtree or onto itself', () => {
    const s = sample();
    expect(moveItem(s, 'g', 'h', 'inside')).toBe(s);
    expect(moveItem(s, 'g', 'c', 'after')).toBe(s);
    expect(moveItem(s, 'g', 'g', 'before')).toBe(s);
    expect(moveItem(s, 'zzz', 'a', 'before')).toBe(s);
  });

  it('nudges within siblings and stops at the ends', () => {
    expect(ids(nudgeItem(sample(), 'g', -1))).toEqual(['g', 'a', 'd']);
    expect(ids(nudgeItem(sample(), 'a', 1))).toEqual(['g', 'a', 'd']);
    const s = sample();
    expect(nudgeItem(s, 'a', -1)).toBe(s);
  });

  it('updates and clears fields', () => {
    const n = updateItem(sample(), 'a', { title: 'Hello' });
    expect(locate(n, 'a')!.item.title).toBe('Hello');
    expect(locate(updateItem(n, 'a', { title: undefined }), 'a')!.item.title).toBeUndefined();
  });

  it('lists visible rows by collapse state', () => {
    expect(visibleBookmarks(sample(), new Set()).map((r) => `${r.item.id}:${r.depth}`)).toEqual(['a:0', 'g:0', 'b:1', 'h:1', 'c:2', 'd:0']);
    expect(ids(visibleBookmarks(sample(), new Set(['g'])).map((r) => r.item))).toEqual(['a', 'g', 'd']);
  });

  it('finds targets and titles', () => {
    expect(findByTarget(sample(), { type: 'file', path: 'B.md' })!.id).toBe('b');
    expect(findByTarget(sample(), { type: 'file', path: 'B.md', subpath: '#H' })).toBeNull();
    expect(findByTarget(sample(), { type: 'search', query: 'tag:#x' })!.id).toBe('c');
    expect(bookmarkTitle({ id: '1', type: 'file', path: 'x/Note.md' })).toBe('Note');
    expect(bookmarkTitle({ id: '1', type: 'file', path: 'x/Note.md', subpath: '#Intro' })).toBe('Note > Intro');
    expect(bookmarkTitle({ id: '1', type: 'file', path: 'x/Note.md', subpath: '#^abc' })).toBe('Note ^ abc');
    expect(bookmarkTitle({ id: '1', type: 'url', url: 'https://a.b/c' })).toBe('a.b/c');
    expect(bookmarkTitle({ id: '1', type: 'file', path: 'N.md', title: 'Mine' })).toBe('Mine');
  });

  it('rewrites paths on rename', () => {
    const r = renamePaths([{ id: '1', type: 'file', path: 'Dir/A.md' }, { id: '2', type: 'folder', path: 'Dir' }, { id: '3', type: 'file', path: 'Dir2/A.md' }], 'Dir', 'New');
    expect(r.map((i) => i.path)).toEqual(['New/A.md', 'New', 'Dir2/A.md']);
  });
});
