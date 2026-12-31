import 'fake-indexeddb/auto';
import { createStore, set } from 'idb-keyval';
import { describe, expect, it } from 'vitest';
import { createHistoryStore } from '@/features/agent/history/store';
import type { SessionSnapshot, TranscriptItem } from '@/features/agent/types';

let n = 0;
const fresh = () => {
  const name = `history-${++n}`;
  return { name, store: createHistoryStore(name) };
};

function snapshot(id: string, updatedAt = 1, items: TranscriptItem[] = [{ kind: 'user', id: 'u', text: 'Hi', at: 1, checkpoint: null }], title = id): SessionSnapshot {
  return { id, cliSessionId: null, title, createdAt: 1, updatedAt, model: '', items, reads: [], changed: [] };
}

describe('agent history store', () => {
  it('saves, lists newest first, loads and removes', async () => {
    const { store } = fresh();
    await store.save(snapshot('a', 10), 'Chats/a.md');
    await store.save(snapshot('b', 20));
    expect((await store.list()).map((e) => e.id)).toEqual(['b', 'a']);
    await store.save(snapshot('a', 30));
    expect(await store.list()).toEqual([
      { id: 'a', title: 'a', createdAt: 1, updatedAt: 30, notePath: 'Chats/a.md' },
      { id: 'b', title: 'b', createdAt: 1, updatedAt: 20 },
    ]);
    expect(await store.load('a')).toEqual(snapshot('a', 30));
    await store.remove('a');
    expect((await store.list()).map((e) => e.id)).toEqual(['b']);
    expect(await store.load('a')).toBeNull();
  });

  it('never saves a conversation without items', async () => {
    const { store } = fresh();
    await store.save(snapshot('a', 1, []));
    expect(await store.list()).toEqual([]);
  });

  it('keeps the newest 100', async () => {
    const { store } = fresh();
    for (let i = 1; i <= 101; i++) await store.save(snapshot(`c${i}`, i));
    const list = await store.list();
    expect(list).toHaveLength(100);
    expect(list.at(-1)?.id).toBe('c2');
    expect(await store.load('c1')).toBeNull();
  });

  it('cuts tool results and drops approvals', async () => {
    const { store } = fresh();
    const tool: TranscriptItem = { kind: 'tool', id: 't', name: 'Read', input: {}, status: 'done', result: 'x'.repeat(5000), approval: { title: 'Read', paths: [], canRemember: false } };
    await store.save(snapshot('a', 1, [tool]));
    const item = (await store.load('a'))!.items[0] as Extract<TranscriptItem, { kind: 'tool' }>;
    expect(item.result).toHaveLength(2000);
    expect(item).not.toHaveProperty('approval');
    expect(tool.approval).toBeDefined();
  });

  it('keeps the newer of two racing saves', async () => {
    const { store } = fresh();
    await Promise.all([store.save(snapshot('a', 2, undefined, 'new')), store.save(snapshot('a', 1, undefined, 'old'))]);
    expect((await store.load('a'))?.title).toBe('new');
    expect((await store.list())[0].title).toBe('new');
  });

  it('gives null for a record of the wrong shape', async () => {
    const { name, store } = fresh();
    await store.save(snapshot('a'));
    const raw = createStore(`tessera-agent-history:${name}`, 'conversations');
    for (const bad of [42, { id: 'a' }, { ...snapshot('a'), items: [{ kind: 'nope', id: 'x' }] }, snapshot('other')]) {
      await set('c:a', bad, raw);
      expect(await store.load('a')).toBeNull();
    }
    await set('index', 'broken', raw);
    expect(await store.list()).toEqual([]);
  });
});
