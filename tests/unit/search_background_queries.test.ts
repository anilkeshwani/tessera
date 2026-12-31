import { describe, expect, it, vi } from 'vitest';
import { SearchCore } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';

function host() {
  const replies: SearchReply[] = [];
  const handle = createSearchHost((r) => replies.push(r), new SearchCore(), () => null);
  const items = Array.from({ length: 40 }, (_, i) => ({ path: `n${i}.md`, mtime: 1, ctime: 1, size: 10, text: `apple pear ${i % 2 ? 'plum' : 'fig'}` }));
  handle({ type: 'set', items });
  const done = (id: number) => replies.find((r) => r.id === id && r.done);
  const paths = (id: number) => replies.filter((r) => r.id === id).flatMap((r) => r.results.map((x) => x.path));
  return { handle, replies, done, paths };
}

describe('background search queries', () => {
  it('a foreground query does not cancel a background one, and the reverse', async () => {
    const h = host();
    h.handle({ type: 'query', id: 1, query: 'plum', options: {}, background: true });
    h.handle({ type: 'query', id: 2, query: 'fig', options: {} });
    h.handle({ type: 'query', id: 3, query: 'apple', options: {}, background: true });
    await vi.waitFor(() => expect(h.done(1) && h.done(2) && h.done(3)).toBeTruthy());
    expect(h.paths(1)).toHaveLength(20);
    expect(h.paths(2)).toHaveLength(20);
    expect(h.paths(3)).toHaveLength(40);
    expect(h.replies.some((r) => r.canceled)).toBe(false);
  });

  it('background queries run in order and all complete', async () => {
    const h = host();
    for (let id = 1; id <= 5; id++) h.handle({ type: 'query', id, query: 'pear', options: {}, background: true });
    await vi.waitFor(() => expect(h.done(5)).toBeTruthy());
    const order = h.replies.filter((r) => r.done).map((r) => r.id);
    expect(order).toEqual([1, 2, 3, 4, 5]);
    for (let id = 1; id <= 5; id++) expect(h.paths(id)).toHaveLength(40);
  });

  it('a newer foreground query still supersedes an older foreground one', async () => {
    const h = host();
    h.handle({ type: 'query', id: 1, query: 'plum', options: {} });
    h.handle({ type: 'query', id: 2, query: 'fig', options: {} });
    await vi.waitFor(() => expect(h.done(2)).toBeTruthy());
    expect(h.paths(1)).toEqual([]);
    expect(h.paths(2)).toHaveLength(20);
  });

  it('a background query interrupted by a foreground one finishes afterwards', async () => {
    const replies: SearchReply[] = [];
    const handle = createSearchHost((r) => replies.push(r), new SearchCore(), () => null);
    const items = Array.from({ length: 6000 }, (_, i) => ({ path: `n${i}.md`, mtime: 1, ctime: 1, size: 10, text: `apple pear ${i % 2 ? 'plum' : 'fig'} word${i}` }));
    handle({ type: 'set', items });
    handle({ type: 'query', id: 1, query: '/wor.\\d+/', options: {}, background: true });
    // Let the background query start and yield before the foreground one arrives.
    await new Promise((r) => setTimeout(r, 5));
    handle({ type: 'query', id: 2, query: 'fig', options: {} });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 1 && r.done) && replies.some((r) => r.id === 2 && r.done)).toBe(true), { timeout: 10_000 });
    expect(replies.some((r) => r.canceled)).toBe(false);
  });
});
