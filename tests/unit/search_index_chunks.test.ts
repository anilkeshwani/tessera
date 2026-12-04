import { beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain ESM helper shared with the e2e perf spec, no type declarations
import { generateVault } from '../../scripts/synthetic_vault_lib.mjs';
import { SearchCore, type DocInput, type IndexSnapshot } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';
import { joinChunks, openSnapshotStore, type SnapshotStore } from '@/core/search/persist';

const QUERIES = ['lorem', 'dolor sit', '"dolor sit"', 'tag:#project', 'section:lorem', '[rating:>50]', 'task-todo:dolor', '/lor[a-z]m/', 'file:alpha', 'cafe -lorem'];

function vault(n: number): DocInput[] {
  const files = generateVault(n, 4) as { path: string; text: string }[];
  return files.map((f, i) => ({ path: f.path, mtime: 1000 + i, ctime: 1000 + i, size: f.text.length, text: f.text }));
}

const listing = (items: DocInput[]) => items.map(({ path, mtime, ctime, size }) => ({ path, mtime, ctime, size }));

function built(items: DocInput[]): SearchCore {
  const core = new SearchCore();
  core.set(listing(items));
  core.set(items);
  return core;
}

const run = (core: SearchCore, q: string) => core.run(q, { now: 0 });

/** Word -> postings with global ids, independent of word order. */
function postings(s: IndexSnapshot): Map<string, number[]> {
  const out = new Map<string, number[]>();
  let from = 0;
  s.toks.forEach((t, k) => {
    out.set(t, Array.from(s.post.subarray(from, s.ends[k])));
    from = s.ends[k];
  });
  return out;
}

describe('chunked search snapshot', () => {
  it('splits into pieces that join back into the whole snapshot', () => {
    const core = built(vault(230));
    const whole = structuredClone(core.snapshot());
    for (const size of [1, 7, 100, 230, 1000]) {
      const pieces = structuredClone(core.snapshotChunks(size));
      expect(pieces).toHaveLength(Math.ceil(230 / size));
      for (const p of pieces) expect(p.paths.length).toBeLessThanOrEqual(size);
      const joined = joinChunks(pieces)!;
      expect(joined.paths).toEqual(whole.paths);
      expect(joined.texts).toEqual(whole.texts);
      expect(Array.from(joined.mtimes)).toEqual(Array.from(whole.mtimes));
      expect(Array.from(joined.fmEnds)).toEqual(Array.from(whole.fmEnds));
      expect(postings(joined)).toEqual(postings(whole));
    }
  });

  it('restored piece by piece, answers every query as the freshly built index does', () => {
    const items = vault(230);
    const fresh = built(items);
    for (const size of [1, 37, 1000]) {
      const pieces = structuredClone(built(items).snapshotChunks(size));
      const core = new SearchCore();
      core.set(listing(items));
      const taken: string[] = [];
      pieces.forEach((p, i) => taken.push(...core.restore(p, i === pieces.length - 1)));
      expect(taken.sort()).toEqual(items.map((i) => i.path).sort());
      for (const q of QUERIES) expect(run(core, q), q).toEqual(run(fresh, q));
    }
  });

  it('keeps answering correctly as notes change after the postings were packed into one buffer', () => {
    const items = vault(120);
    const core = built(items);
    core.snapshot();
    const changed = items.map((d, i) => (i % 3 ? d : { ...d, mtime: d.mtime + 1, text: `${d.text}\nlorem cafe dolor sit ${i}` }));
    core.set(changed.filter((_, i) => i % 3 === 0));
    const fresh = built(changed);
    for (const q of QUERIES) expect(run(core, q), q).toEqual(run(fresh, q));
  });

  it('answers from the restored pieces before the rest is read', () => {
    const items = vault(120);
    const pieces = structuredClone(built(items).snapshotChunks(40));
    const partial = new SearchCore();
    partial.set(listing(items));
    partial.restore(pieces[0], false);
    const firstPaths = new Set(pieces[0].paths);
    // File names match without text, so ask for content matches only.
    const res = run(partial, 'content:lorem');
    expect(res.length).toBeGreaterThan(0);
    for (const r of res) expect(firstPaths.has(r.path)).toBe(true);
  });
});

describe('search host restoring pieces', () => {
  it('holds a query until the first piece is restored, then streams results from it', async () => {
    const items = vault(90);
    const pieces = structuredClone(built(items).snapshotChunks(30));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store: SnapshotStore = {
      load: async () => joinChunks(pieces),
      async *chunks() {
        yield pieces[0];
        await gate;
        yield* pieces.slice(1);
      },
      save: async () => {},
    };
    const replies: SearchReply[] = [];
    const host = createSearchHost((r) => replies.push(r), new SearchCore(), () => store);
    host({ type: 'open', vault: 'chunks' });
    host({ type: 'set', items: listing(items) });
    host({ type: 'restore', id: 1 });
    host({ type: 'query', id: 2, query: 'content:lorem', options: { limit: 1000 } });
    await vi.waitFor(() => expect(replies.find((r) => r.id === 2 && r.done)).toBeDefined());
    const got = replies.filter((r) => r.id === 2).flatMap((r) => r.results.map((x) => x.path));
    expect(got.length).toBeGreaterThan(0);
    const first = new Set(pieces[0].paths);
    for (const p of got) expect(first.has(p)).toBe(true);
    expect(replies.find((r) => r.id === 1)).toBeUndefined();

    release();
    await vi.waitFor(() => expect(replies.find((r) => r.id === 1)?.paths).toHaveLength(90));
    host({ type: 'query', id: 3, query: 'lorem', options: { limit: 1000 } });
    await vi.waitFor(() => expect(replies.find((r) => r.id === 3 && r.done)).toBeDefined());
    expect(replies.filter((r) => r.id === 3).flatMap((r) => r.results).length).toBe(run(built(items), 'lorem').length);
  });
});

describe('search host reporting its write', () => {
  it('reports once the loaded index has been written, and at once when nothing is due', async () => {
    const items = vault(40);
    let saved = 0;
    let finish!: () => void;
    const store: SnapshotStore = {
      load: async () => undefined,
      save: () => new Promise<void>((r) => (finish = () => (saved++, r()))),
    };
    const replies: SearchReply[] = [];
    const host = createSearchHost((r) => replies.push(r), new SearchCore(), () => store);
    host({ type: 'open', vault: 'write' });
    host({ type: 'set', items });
    host({ type: 'loaded' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(replies.some((r) => r.persisted)).toBe(false);
    finish();
    await vi.waitFor(() => expect(replies.filter((r) => r.persisted)).toHaveLength(1));
    expect(saved).toBe(1);
    host({ type: 'loaded' });
    expect(replies.filter((r) => r.persisted)).toHaveLength(2);
  });
});

describe('chunked snapshot store in IndexedDB', () => {
  beforeAll(async () => {
    const fake = await import('fake-indexeddb');
    Object.assign(globalThis, { indexedDB: fake.default, IDBKeyRange: fake.IDBKeyRange });
  });

  it('saves pieces, reads them back in order and drops pieces a smaller save no longer has', async () => {
    const core = built(vault(50));
    const store = openSnapshotStore('chunk-store')!;
    await store.save(core.snapshotChunks(10));
    const read: IndexSnapshot[] = [];
    for await (const c of store.chunks!()) read.push(c);
    expect(read.map((c) => c.paths.length)).toEqual([10, 10, 10, 10, 10]);
    expect((await store.load())!.paths).toEqual(core.snapshot().paths);

    await store.save(core.snapshotChunks(25));
    const again: IndexSnapshot[] = [];
    for await (const c of store.chunks!()) again.push(c);
    expect(again.map((c) => c.paths.length)).toEqual([25, 25]);
  });
});
