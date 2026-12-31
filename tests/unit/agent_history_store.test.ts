// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { createStore, set } from 'idb-keyval';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { AgentController } from '@/features/agent/controller';
import { createAgentHub } from '@/features/agent/hub';
import { createHistoryStore } from '@/features/agent/history/store';
import { createConversations } from '@/features/agent/history/conversations';
import { createTurnLog } from '@/features/agent/turns';
import { DEFAULT_PREFS, type AgentSession, type Exclusion, type SessionSnapshot, type TranscriptItem } from '@/features/agent/types';
import { vaultIdentity } from '@/features/customize/plugins/deviceStore';
import type { AgentProcessEvent, NativeAgent } from '@/platform/agentNative';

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

  it('keeps the provider next to the session id, and refuses an unknown one', async () => {
    const { store } = fresh();
    const saved: SessionSnapshot = { ...snapshot('a'), cliSessionId: 'thread', provider: 'codex-api' };
    await store.save(saved);
    expect(await store.load('a')).toEqual(saved);
    await store.save({ ...saved, provider: 'other' as never, updatedAt: 2 });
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

describe('agent controller', () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
    localStorage.clear();
  });

  async function setup(root: string, links: Record<string, string | null> = {}) {
    const fs = new MemoryFS('Notes', { 'Private/x.md': '' });
    Object.assign(fs, { vault: { id: 'v' }, absolutePath: () => root });
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    await metadata.start();
    const app = { fs, vault, settings, metadata, ui: { notice: vi.fn() }, workspace: { activeFile: () => null, activeLeaf: () => null } } as unknown as App;
    const lead = (p: string) => {
      const hit = Object.keys(links).find((l) => p === `${root}/${l}` || p.startsWith(`${root}/${l}/`));
      return hit === undefined ? p : links[hit] === null ? null : links[hit] + p.slice(root.length + 1 + hit.length);
    };
    const native = {
      probe: async () => ({ found: false, git: false, sandbox: false }),
      onEvent: () => () => {},
      stop: () => {},
      realPaths: vi.fn(async (_: string, paths: string[]) => paths.map(lead)),
    } as unknown as NativeAgent;
    const start = () => {
      const hub = createAgentHub(app, native);
      cleanup.push(() => hub.dispose());
      return hub.create();
    };
    cleanup.push(() => metadata.dispose());
    const notes = () => vault.markdownFiles().map((f) => f.path).filter((p) => p !== 'Private/x.md');
    return { app, start, notes, native };
  }

  async function change(controller: AgentController) {
    controller.session()!.noteRestored(['Plan.md']);
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.all(pending);
  }

  it('keeps the conversations of two vaults with one folder name apart', async () => {
    const [work, personal] = [await setup('/work/Notes'), await setup('/personal/Notes')];
    await createHistoryStore(vaultIdentity(work.app)).save(snapshot('only-work'));
    expect((await work.start().hub.conversations.refresh()).map((e) => e.id)).toEqual(['only-work']);
    expect(await personal.start().hub.conversations.refresh()).toEqual([]);
  });

  it.each([
    ['an excluded folder', '/a/Notes/Private', 'leads to an excluded folder'],
    ['a place outside the vault', '/elsewhere', 'leads outside the vault'],
    ['nowhere', null, 'could not be checked'],
  ])('writes no conversation note through a link to %s, and says so once', async (_, target, reason) => {
    const { app, start, notes } = await setup('/a/Notes', { 'Agent conversations': target });
    const id = `note-${reason}`;
    await createHistoryStore(vaultIdentity(app)).save(snapshot(id));
    const controller = start();
    controller.hub.consent.update({ exclude: ['Private'] });
    await controller.openConversation(id);
    await change(controller);
    await change(controller);
    expect(notes()).toEqual([]);
    const said = controller.session()!.items.filter((i) => i.kind === 'notice');
    expect(said).toMatchObject([{ level: 'info', text: expect.stringContaining(reason) }]);
  });

  /** A turn whose changed files are compared only when `compare` is called. */
  async function turn({ start, native }: Awaited<ReturnType<typeof setup>>) {
    const listeners = new Set<(e: AgentProcessEvent) => void>();
    const emit = (e: AgentProcessEvent) => listeners.forEach((cb) => cb(e));
    let compared = () => {};
    const changes = vi.fn(() => new Promise((r) => (compared = () => r([{ path: 'Plan.md', status: 'modified', binary: false, added: 1, removed: 0 }]))));
    let states = 0;
    let process = 0;
    Object.assign(native, {
      symlinks: async () => [],
      start: async (id: number) => void (process = id),
      stop: (id: number) => emit({ type: 'exit', id, code: 0, signal: null }),
      write: () => {},
      onEvent: (cb: typeof emit) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      checkpoint: { snapshot: async () => `c${states++}`, changes },
    });
    const controller = start();
    await controller.send('go');
    const { id } = controller.session()!;
    const end = () => emit({ type: 'lines', id: process, lines: [JSON.stringify({ type: 'result', subtype: 'success', is_error: false })] });
    return { controller, id, end, changes, compare: () => compared() };
  }

  it.each(['new', 'open', 'dispose'] as const)('saves the changes card of a turn that just ended or is cut short (%s)', async (how) => {
    for (const ended of [true, false]) {
      const env = await setup(`/c-${how}-${ended}/Notes`);
      Object.assign(env.app.ui, { confirm: async () => true });
      const store = createHistoryStore(vaultIdentity(env.app));
      await store.save(snapshot('other'));
      const { controller, id, end, changes, compare } = await turn(env);
      if (ended) end();
      expect(controller.session()!.status()).toBe(ended ? 'idle' : 'running');
      if (how === 'new') await controller.newConversation();
      else if (how === 'open') await controller.openConversation('other');
      else controller.hub.dispose();
      expect(controller.session()?.id).toBe(how === 'open' ? 'other' : undefined);
      await vi.waitFor(() => expect(changes).toHaveBeenCalled());
      // The window can close before the comparison is done.
      await vi.waitFor(async () => expect((await store.load(id))?.items.map((i) => i.kind)).toEqual(['user']));
      compare();
      await vi.waitFor(async () => expect((await store.load(id))?.items.map((i) => i.kind)).toEqual(['user', 'changes']));
    }
  });

  it('stores a conversation at once when the window closes, and its note after the comparison', async () => {
    const env = await setup('/flush/Notes');
    const store = createHistoryStore(vaultIdentity(env.app));
    const { id, end, changes, compare } = await turn(env);
    end();
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await vi.waitFor(async () => expect((await store.load(id))?.items.map((i) => i.kind)).toEqual(['user']));
    expect(env.notes()).toEqual([]);
    await vi.waitFor(() => expect(changes).toHaveBeenCalled());
    compare();
    await Promise.all(pending);
    expect((await store.load(id))?.items.map((i) => i.kind)).toEqual(['user', 'changes']);
    expect(env.notes()).toHaveLength(1);
  });

  it('writes the note when the folder is an ordinary one', async () => {
    const { app, start, notes } = await setup('/b/Notes');
    await createHistoryStore(vaultIdentity(app)).save(snapshot('plain'));
    const controller = start();
    await controller.openConversation('plain');
    await change(controller);
    expect(notes()).toEqual([expect.stringMatching(/^Agent conversations\//)]);
  });
});

describe('the notes of several conversations', () => {
  async function setup(settleMs?: number) {
    const vault = new Vault(new MemoryFS('v', {}));
    await vault.load();
    const app = { vault, fs: vault.fs, metadata: { getCache: () => null, on: () => () => {} }, ui: { notice: vi.fn() } } as unknown as App;
    const conversations = createConversations({
      app,
      prefs: () => ({ ...DEFAULT_PREFS, saveTranscripts: true }),
      exclusion: { isExcluded: () => false } as unknown as Exclusion,
      turns: createTurnLog(),
      place: null,
      openSession: () => undefined,
      settleMs,
    });
    const session = (id: string, settled = Promise.resolve()) => {
      const saved = snapshot(id, 1, undefined, 'Same title');
      return { id, items: saved.items, status: () => 'idle', snapshot: () => saved, settled: () => settled, dispose() {} } as unknown as AgentSession;
    };
    const notes = () => vault.markdownFiles().map((f) => f.path);
    return { conversations, session, notes };
  }

  it('get names of their own when both are saved at once with one title', async () => {
    const { conversations, session, notes } = await setup();
    for (const id of ['one', 'two']) {
      const s = session(id);
      conversations.mark(s);
      conversations.close(s);
    }
    await conversations.flush();
    expect(new Set(notes()).size).toBe(2);
  });

  it('do not wait forever for the changes of the last turn', async () => {
    const { conversations, session, notes } = await setup(1);
    const s = session('slow', new Promise(() => {}));
    conversations.mark(s);
    conversations.close(s);
    await conversations.flush();
    expect(notes()).toHaveLength(1);
  });
});
