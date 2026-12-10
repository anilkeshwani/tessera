import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain ESM helper shared with the e2e perf spec, no type declarations
import { generateVault } from '../../scripts/synthetic_vault_lib.mjs';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { createSearchEngine } from '@/core/search';
import { SNAPSHOT_VERSION, SearchCore, type DocInput, type IndexSnapshot } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const QUERIES = ['lorem', 'dolor sit', '"dolor sit"', 'tag:#project', 'section:lorem', '[rating:>50]', 'task-todo:dolor', '/lor[a-z]m/', 'file:alpha', 'resume', 'cafe -lorem'];

function vault(n = 300): DocInput[] {
  const files = generateVault(n, 3) as { path: string; text: string }[];
  files[5].text = files[5].text.replace('# ', '# Straße café … ');
  files[6].text += '\nMy résumé.\n';
  return files.map((f, i) => ({ path: f.path, mtime: 1000 + i, ctime: 1000 + i, size: f.text.length, text: f.text }));
}

const listing = (items: DocInput[]) => items.map(({ path, mtime, ctime, size }) => ({ path, mtime, ctime, size }));

function built(items: DocInput[]): SearchCore {
  const core = new SearchCore();
  core.set(listing(items));
  core.set(items);
  return core;
}

/** A snapshot as IndexedDB hands it back: a structured clone. */
function saved(core: SearchCore): IndexSnapshot {
  return structuredClone(core.snapshot());
}

const run = (core: SearchCore, q: string) => core.run(q, { now: 0 });

describe('search index persistence: snapshot and restore', () => {
  it('restores an index that answers every query as the freshly built one does', () => {
    const items = vault();
    const snap = saved(built(items));
    const restored = new SearchCore();
    restored.set(listing(items));
    expect(restored.restore(snap).sort()).toEqual(items.map((i) => i.path).sort());
    const fresh = built(items);
    for (const q of QUERIES) expect(run(restored, q), q).toEqual(run(fresh, q));
  });

  it('skips notes whose mtime or size changed since the snapshot', () => {
    const items = vault();
    const snap = saved(built(items));
    const now = items.map((i) => ({ ...i }));
    now[10] = { ...now[10], mtime: now[10].mtime + 1, text: now[10].text + '\nzyzzyva\n' };
    now[11] = { ...now[11], size: now[11].size! + 9, text: now[11].text + '\nquuxquux\n' };
    const core = new SearchCore();
    core.set(listing(now));
    const taken = core.restore(snap);
    expect(taken).not.toContain(now[10].path);
    expect(taken).not.toContain(now[11].path);
    expect(taken).toHaveLength(items.length - 2);
    // The stale notes keep no old text or postings until their new text arrives.
    expect(run(core, 'file:' + JSON.stringify(baseName(now[10].path)) + ' lorem')).toEqual([]);
    core.set([now[10], now[11]]);
    for (const q of [...QUERIES, 'zyzzyva', 'quuxquux']) expect(run(core, q), q).toEqual(run(built(now), q));
  });

  it('ignores a snapshot written by another index version', () => {
    const items = vault(50);
    const snap = { ...saved(built(items)), version: SNAPSHOT_VERSION - 1 };
    const core = new SearchCore();
    core.set(listing(items));
    expect(core.restore(snap)).toEqual([]);
    expect(run(core, 'content:lorem')).toEqual([]);
  });

  it('drops deleted notes and reads renamed ones again', () => {
    const items = vault(80);
    const snap = saved(built(items));
    const deleted = items[3].path;
    const renamedFrom = items[4].path;
    const renamed = { ...items[4], path: 'Moved/' + baseName(renamedFrom) };
    const now = items.filter((_, i) => i !== 3 && i !== 4).concat(renamed);
    const core = new SearchCore();
    core.set(listing(now));
    const taken = core.restore(snap);
    expect(taken).not.toContain(deleted);
    expect(taken).not.toContain(renamedFrom);
    expect(taken).not.toContain(renamed.path);
    expect(taken).toHaveLength(now.length - 1);
    core.set([renamed]);
    for (const q of QUERIES) expect(run(core, q), q).toEqual(run(built(now), q));
    expect(core.run('lorem', { limit: 10_000 }).map((r) => r.path)).not.toContain(deleted);
  });

  it('keeps text that arrived before the restore', () => {
    const items = vault(40);
    const snap = saved(built(items));
    const now = items.map((i) => ({ ...i }));
    now[2] = { ...now[2], text: now[2].text + '\nfresher words\n' };
    const core = new SearchCore();
    core.set(listing(now));
    core.set([now[2]]);
    expect(core.restore(snap)).not.toContain(now[2].path);
    expect(run(core, 'fresher').map((r) => r.path)).toEqual([now[2].path]);
  });
});

function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

describe('search index persistence: IndexedDB', () => {
  beforeAll(async () => {
    const fake = await import('fake-indexeddb');
    Object.assign(globalThis, { indexedDB: fake.default, IDBKeyRange: fake.IDBKeyRange });
  });

  const open: { metadata: MetadataCache; engine: SearchEngine }[] = [];
  afterEach(() => {
    for (const o of open.splice(0)) {
      o.metadata.dispose();
      (o.engine as unknown as { dispose(): void }).dispose();
    }
  });

  it('writes the index once loaded and restores it in a new host', async () => {
    const items = vault(60);
    const replies: SearchReply[] = [];
    const first = createSearchHost((r) => replies.push(r));
    first({ type: 'open', vault: 'persist-host' });
    first({ type: 'set', items: listing(items) });
    first({ type: 'restore', id: 1 });
    await vi.waitFor(() => expect(replies.find((r) => r.id === 1)?.paths).toEqual([]));
    first({ type: 'set', items });
    first({ type: 'loaded' });

    await vi.waitFor(
      async () => {
        const got: SearchReply[] = [];
        const second = createSearchHost((r) => got.push(r));
        second({ type: 'open', vault: 'persist-host' });
        second({ type: 'set', items: listing(items) });
        second({ type: 'restore', id: 7 });
        await vi.waitFor(() => expect(got.find((r) => r.id === 7)).toBeDefined());
        expect(got.find((r) => r.id === 7)!.paths!.length).toBe(items.length);
      },
      { timeout: 5000, interval: 200 },
    );
  });

  it('rewrites the stored index soon after a single deletion, so the deleted text leaves disk', async () => {
    const items = vault(60);
    const host = createSearchHost(() => {});
    host({ type: 'open', vault: 'persist-delete' });
    host({ type: 'set', items: listing(items) });
    host({ type: 'restore', id: 1 });
    host({ type: 'set', items });
    host({ type: 'loaded' });
    const { openSnapshotStore } = await import('@/core/search/persist');
    const store = openSnapshotStore('persist-delete')!;
    await vi.waitFor(async () => expect((await store.load())?.paths.length).toBe(60), { timeout: 5000, interval: 100 });
    // One deletion is far below the change count that normally triggers a write.
    host({ type: 'delete', paths: [items[3].path] });
    await vi.waitFor(async () => expect((await store.load())?.paths).not.toContain(items[3].path), { timeout: 5000, interval: 100 });
  });

  it('reads only changed notes on a second launch', async () => {
    const files = Object.fromEntries((generateVault(40, 5) as { path: string; text: string }[]).map((f) => [f.path, f.text]));
    const fs = new MemoryFS('persist-engine', files);
    const launch = async () => {
      const v = new Vault(fs);
      await v.load();
      const settings = new SettingsStore(fs);
      const metadata = createMetadataCache(v, settings);
      const engine = createSearchEngine(v, metadata, settings);
      open.push({ metadata, engine });
      await metadata.start();
      return engine;
    };
    const first = await launch();
    expect((await first.search('lorem', { limit: 1000 })).length).toBe(40);
    // The host writes after a short delay; wait for the record, then end the session.
    const { openSnapshotStore } = await import('@/core/search/persist');
    const store = openSnapshotStore('persist-engine')!;
    await vi.waitFor(async () => expect((await store.load())?.paths.length).toBe(40), { timeout: 10_000, interval: 100 });
    for (const o of open.splice(0)) {
      o.metadata.dispose();
      (o.engine as unknown as { dispose(): void }).dispose();
    }

    const changed = Object.keys(files)[0];
    await new Promise((r) => setTimeout(r, 5));
    await fs.writeText(changed, files[changed] + '\nzyzzyva\n');
    const spy = vi.spyOn(fs, 'readTextMany');
    const second = await launch();
    const res = await second.search('lorem', { limit: 1000 });
    expect(res.length).toBe(40);
    expect((await second.search('zyzzyva')).map((r) => r.path)).toEqual([changed]);
    // The metadata cache re-reads the changed note and shares its text; search reads nothing itself.
    expect(spy.mock.calls.flatMap((c) => c[0])).toEqual([changed]);
  });
});
