// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { AgentController } from '@/features/agent/controller';
import { createHistoryStore } from '@/features/agent/history/store';
import { createAgentHub } from '@/features/agent/hub';
import { createAgentHost } from '@/features/agent/placement';
import { AGENT_VIEW, noteInView, placementStore } from '@/features/agent/placementStore';
import type { SessionSnapshot } from '@/features/agent/types';
import { vaultIdentity } from '@/features/customize/plugins/deviceStore';
import { agentLazyFeature } from '@/features/lazyFeatures';
import type { NativeAgent } from '@/platform/agentNative';
import type { Leaf } from '@/ui/api';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

/** The surfaces that are drawn now. */
const surfaces = vi.hoisted(() => new Set<{ agent: unknown; placement: string }>());
vi.mock('@/features/agent/AgentPane', async (original) => {
  const { onCleanup } = await import('solid-js');
  return {
    ...(await original<object>()),
    AgentPane: (props: { agent: unknown; placement: string }) => {
      const surface = { agent: props.agent, placement: props.placement };
      surfaces.add(surface);
      onCleanup(() => surfaces.delete(surface));
      return null;
    },
  };
});

const KEY = 'tessera:agent-placement:memory|v|/v';
const conversation = (id: string, provider: 'claude' | 'codex' = 'claude'): SessionSnapshot => ({ id, title: `About ${id}`, provider, cliSessionId: null, model: '', items: [{ kind: 'user', id: 'u', text: id, at: 0, checkpoint: null }], reads: [], changed: [], usage: { contextTokens: 0, contextWindow: 0, costUsd: 0 }, createdAt: 1, updatedAt: 1 }) as unknown as SessionSnapshot;

const native = {
  probe: async () => ({ provider: 'claude', found: true, git: true, sandbox: true }),
  start: async () => {},
  write: () => {},
  stop: () => {},
  symlinks: async () => [],
  realPaths: async (_: string, paths: string[]) => paths,
  checkpoint: { snapshot: async () => null, changes: async () => [] },
  onEvent: () => () => {},
} as unknown as NativeAgent;

const cleanup: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
  delete (window as { tesseraNative?: unknown }).tesseraNative;
});

async function setup() {
  const fs = Object.assign(new MemoryFS('v', { 'A.md': '', 'B.md': '' }), { vault: { id: 'v' }, absolutePath: () => '/v' });
  const vault = new Vault(fs);
  await vault.load();
  const workspace = new WorkspaceImpl(() => false);
  const confirm = vi.fn(async () => true);
  const app = { fs, vault, workspace, settings: new SettingsStore(fs), metadata: { on: () => () => {}, getCache: () => null }, ui: { notice: vi.fn(), confirm }, commands: new CommandRegistry() } as unknown as App;
  workspace.app = app;
  const side = () => workspace.paneList().find((p) => p.id === 'agent')?.side;
  const tabs = () => workspace.leaves().filter((l) => l.viewState().type === AGENT_VIEW);
  return { app, workspace, confirm, side, tabs };
}

async function withHost() {
  const t = await setup();
  const start = () => {
    const hub = createAgentHub(t.app, native);
    const host = createAgentHost(t.app, hub);
    cleanup.push(() => {
      host.dispose();
      hub.dispose();
    });
    return { hub, host };
  };
  const save = async (...list: SessionSnapshot[]) => {
    for (const s of list) await createHistoryStore(vaultIdentity(t.app)).save(s);
  };
  /** Draws a tab as the workspace does while it is in front. */
  const show = (leaf: Leaf) => cleanup.push(render(() => createComponent(t.workspace.viewDef(AGENT_VIEW)!.component, { leaf }), document.createElement('div')));
  const showPane = () => cleanup.push(render(t.workspace.paneList().find((p) => p.id === 'agent')!.component, document.createElement('div')));
  const title = (leaf: Leaf) => t.workspace.viewDef(AGENT_VIEW)!.title!(leaf.viewState());
  return { ...t, start, save, show, showPane, title };
}

const drawn = () => [...surfaces];

describe('stored side', () => {
  it('is the right one by default and for a value it does not know', async () => {
    expect(placementStore((await setup()).app).side()).toBe('right');
    localStorage.setItem(KEY, 'floating');
    expect(placementStore((await setup()).app).side()).toBe('right');
  });

  it('is read and written per vault on this device', async () => {
    localStorage.setItem(KEY, 'left');
    const store = placementStore((await setup()).app);
    expect(store.side()).toBe('left');
    store.setSide('right');
    expect([store.side(), localStorage.getItem(KEY)]).toEqual(['right', 'right']);
  });
});

describe('the docked agent', () => {
  it('moves to the other sidebar and stays the same agent', async () => {
    const { start, showPane, side, workspace } = await withHost();
    const { host } = start();
    const agent = host.docked();
    host.setSide('left');
    showPane();
    expect([side(), localStorage.getItem(KEY)]).toEqual(['left', 'left']);
    expect(workspace.sidebars.left).toMatchObject({ active: 'agent', open: true });
    expect(drawn()).toEqual([{ agent, placement: 'left' }]);
  });

  it('opens its last conversation again after a start, unless that is gone', async () => {
    const { app, start, save } = await withHost();
    await save(conversation('a'));
    const first = start();
    await first.host.docked().openConversation('a');
    await vi.waitFor(() => expect(first.host.docked().session()?.id).toBe('a'));
    await vi.waitFor(() => expect(placementStore(app).dockedConversation()).toBe('a'));
    first.host.dispose();
    first.hub.dispose();
    const second = start();
    await vi.waitFor(() => expect(second.host.docked().session()?.id).toBe('a'));
  });
});

describe('agent tabs', () => {
  it('each have an agent of their own, and take it along when closed', async () => {
    const { start, show, tabs, title } = await withHost();
    const { host, hub } = start();
    host.newTab();
    host.newTab();
    tabs().forEach(show);
    const agents = drawn().map((s) => s.agent);
    expect(new Set([...agents, host.docked()]).size).toBe(3);
    expect(tabs().map((l) => l.pinned())).toEqual([false, false]);
    (agents[1] as AgentController).chooseProvider('codex');
    expect(tabs().map(title)).toEqual(['Claude Code', 'Codex']);
    tabs()[0].close();
    expect(hub.agents()).toEqual([host.docked(), agents[1]]);
  });

  it('open the conversation of the saved layout with its title until then', async () => {
    const { start, save, show, tabs, title, workspace } = await withHost();
    await save(conversation('a', 'codex'));
    const { hub } = start();
    const leaf = workspace.openView(AGENT_VIEW, { target: 'tab', state: { conversation: 'a', title: 'Saved title', provider: 'codex' } });
    show(leaf);
    expect(title(leaf)).toBe('Saved title · Codex');
    await vi.waitFor(() => expect(title(leaf)).toBe('About a · Codex'));
    // A second tab with it starts empty.
    const twin = workspace.openView(AGENT_VIEW, { target: 'tab', state: { conversation: 'a' } });
    show(twin);
    expect(hub.agents().filter((a) => a.conversation() === 'a')).toHaveLength(1);
    expect(tabs()).toHaveLength(2);
    expect(twin.viewState().state?.conversation).toBeUndefined();
  });

  it('split into a new conversation with the same provider', async () => {
    const { start, save, show, workspace } = await withHost();
    await save(conversation('a', 'codex'));
    start();
    const leaf = workspace.openView(AGENT_VIEW, { target: 'tab', state: { conversation: 'a', provider: 'codex' } });
    show(leaf);
    await vi.waitFor(() => expect(leaf.viewState().state?.title).toBe('About a'));
    expect(workspace.splitActive('right').viewState()).toEqual({ type: AGENT_VIEW, state: { provider: 'codex' } });
  });

  it('show where a conversation is open when it is chosen again, also before the tab was drawn', async () => {
    const { start, save, workspace, tabs } = await withHost();
    await save(conversation('a'), conversation('b'));
    const { host } = start();
    workspace.openView(AGENT_VIEW, { target: 'tab', state: { conversation: 'a' } });
    await workspace.openFile('A.md', { target: 'tab' });
    host.openConversation('a', host.docked());
    expect(workspace.activeLeaf()).toBe(tabs()[0]);
    expect(host.docked().conversation()).toBeNull();
    host.openConversation('b', host.docked());
    await vi.waitFor(() => expect(host.docked().session()?.id).toBe('b'));
  });

  it('ask before they close with a running turn, and show it on their icon', async () => {
    const { start, show, tabs, confirm, workspace } = await withHost();
    const { host } = start();
    host.newTab();
    show(tabs()[0]);
    const agent = host.current();
    expect(workspace.leafStatus(tabs()[0])).toBeUndefined();
    await agent.send('go');
    expect(workspace.leafStatus(tabs()[0])).toBe('running');
    confirm.mockResolvedValueOnce(false);
    tabs()[0].close();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stop the agent and close?' }));
    await confirm.mock.results[0].value;
    expect(tabs()).toHaveLength(1);
    await vi.waitFor(() => {
      tabs()[0]?.close();
      expect(tabs()).toHaveLength(0);
    });
    expect(agent.session()).toBeNull();
  });
});

describe('moving a conversation', () => {
  it('to a tab takes the agent along and docks a new one with its provider', async () => {
    const { start, show, tabs, title } = await withHost();
    const { host, hub } = start();
    const agent = host.docked();
    agent.chooseProvider('grok');
    await agent.send('go');
    host.moveToTab();
    show(tabs()[0]);
    expect(drawn()).toEqual([{ agent, placement: 'tab' }]);
    expect([host.isDocked(agent), host.docked().provider(), hub.agents().length]).toEqual([false, 'grok', 2]);
    expect(title(tabs()[0])).toBe('go · Grok');
    expect(host.current()).toBe(agent);
  });

  it('to the sidebar closes the tab for good, with the turn still running', async () => {
    const { start, show, tabs, confirm, workspace } = await withHost();
    const { host, hub } = start();
    host.newTab();
    show(tabs()[0]);
    const agent = host.current();
    await agent.send('go');
    host.moveToSidebar(agent);
    expect([host.docked(), tabs().length, hub.agents()]).toEqual([agent, 0, [agent]]);
    expect(confirm).not.toHaveBeenCalled();
    expect(agent.session()!.status()).toBe('running');
    workspace.reopenClosed();
    expect(tabs()).toHaveLength(0);
  });

  it('to the sidebar trades places with one that is in use there', async () => {
    const { start, show, tabs } = await withHost();
    const { host } = start();
    const before = host.docked();
    before.setDraft('half a question');
    host.newTab();
    show(tabs()[0]);
    const agent = host.current();
    host.moveToSidebar(agent);
    expect(host.docked()).toBe(agent);
    expect(drawn()).toEqual([{ agent: before, placement: 'tab' }]);
  });
});

describe('notes beside an agent tab', () => {
  it('open in the other tab and leave the agent in view', async () => {
    const { start, tabs, workspace, app } = await withHost();
    start().host.newTab();
    expect(noteInView(app)).toBeNull();
    const agentTab = tabs()[0];
    const note = await workspace.openFile('A.md');
    expect(tabs()).toEqual([agentTab]);
    workspace.setActiveLeaf(agentTab);
    expect(noteInView(app)?.path).toBe('A.md');
    expect(await workspace.openFile('B.md')).toBe(note);
    workspace.setActiveLeaf(agentTab);
    expect(noteInView(app)?.path).toBe('B.md');
  });

  it('names the tab that had the focus last, not one opened in the background or with the same note', async () => {
    const { start, tabs, workspace, app } = await withHost();
    start().host.newTab();
    const toAgent = () => workspace.setActiveLeaf(tabs()[0]);
    const editor = (path: string) => ({ path }) as never;
    const a = await workspace.openFile('A.md', { target: 'tab' });
    const twin = await workspace.openFile('A.md', { target: 'split-right' });
    a.editor = editor('A.md');
    twin.editor = editor('A.md');
    toAgent();
    expect(noteInView(app)?.editor).toBe(twin.editor);
    await workspace.openFile('B.md', { target: 'tab', focus: false });
    expect(noteInView(app)).toEqual({ path: 'A.md', editor: twin.editor });
    workspace.setActiveLeaf(a);
    toAgent();
    expect(noteInView(app)?.editor).toBe(a.editor);
    a.close();
    expect(noteInView(app)?.editor).toBe(twin.editor);
  });
});

describe('startup stub', () => {
  it('stands where the agent was put, and a command replaces it', async () => {
    localStorage.setItem(KEY, 'left');
    (window as { tesseraNative?: unknown }).tesseraNative = { agent: native };
    // Loaded ahead, so that the command does not wait for the modules.
    await import('@/features/agent');
    const { app, workspace, side, tabs } = await setup();
    const off = agentLazyFeature().setup(app) as () => void;
    expect(side()).toBe('left');
    expect(app.commands.get('agent:move-left')!.check!(true)).toBe(false);
    expect(app.commands.get('agent:move-to-sidebar')!.check!(true)).toBe(false);
    app.commands.execute('agent:new-tab');
    await vi.waitFor(() => expect(tabs()).toHaveLength(1));
    expect(side()).toBe('left');
    app.commands.execute('agent:move-right');
    expect(side()).toBe('right');
    off();
    expect([side(), workspace.viewDef(AGENT_VIEW)]).toEqual([undefined, undefined]);
  });
});

describe('the workspace and views that keep their tab', () => {
  it('opens a note in a split when there is no other tab, and uses that one again', async () => {
    const { workspace } = await setup();
    cleanup.push(workspace.registerView({ type: 'keeps', icon: 'file', keepsTab: true, component: () => null }));
    const kept = workspace.openView('keeps', { target: 'current' });
    for (const leaf of workspace.leaves()) if (leaf !== kept) workspace.closeLeaf(leaf);
    const note = await workspace.openFile('A.md');
    expect(workspace.leaves()).toEqual([kept, note]);
    workspace.setActiveLeaf(kept);
    expect(await workspace.openFile('B.md')).toBe(note);
    expect(kept.viewState().type).toBe('keeps');
  });

  it('lists the leaves by when they had the focus', async () => {
    const { workspace } = await setup();
    const a = await workspace.openFile('A.md', { target: 'tab' });
    const b = await workspace.openFile('B.md', { target: 'tab' });
    workspace.setActiveLeaf(a);
    expect(workspace.recentLeaves().slice(0, 2)).toEqual([a, b]);
    a.close();
    expect(workspace.recentLeaves()).not.toContain(a);
  });
});
