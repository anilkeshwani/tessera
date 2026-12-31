// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComponent, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { AgentController } from '@/features/agent/controller';
import { createAgentHost, mountAgent } from '@/features/agent/placement';
import { AGENT_VIEW, noteInView, placementStore, revealAgent, type AgentPlacement } from '@/features/agent/placementStore';
import { agentLazyFeature } from '@/features/lazyFeatures';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

const surfaces = vi.hoisted(() => [] as { controller: unknown; placement: string }[]);
vi.mock('@/features/agent/AgentPane', async (original) => ({
  ...(await original<object>()),
  AgentPane: (props: { controller: unknown; placement: string }) => {
    surfaces.push({ controller: props.controller, placement: props.placement });
    return null;
  },
}));

const KEY = 'tessera:agent-placement:memory|v|/v';
const controller = { focusComposer: () => {} } as unknown as AgentController;

async function setup() {
  const fs = Object.assign(new MemoryFS('v', { 'A.md': '', 'B.md': '' }), { vault: { id: 'v' }, absolutePath: () => '/v' });
  const vault = new Vault(fs);
  await vault.load();
  const workspace = new WorkspaceImpl(() => false);
  const app = { fs, vault, workspace, settings: new SettingsStore(fs), metadata: { on: () => () => {}, getCache: () => null }, ui: { notice: vi.fn() } } as unknown as App;
  (app as { commands: CommandRegistry }).commands = new CommandRegistry();
  workspace.app = app;
  const side = () => workspace.paneList().find((p) => p.id === 'agent')?.side;
  const tabs = () => workspace.leaves().filter((l) => l.viewState().type === AGENT_VIEW);
  return { app, workspace, side, tabs };
}

beforeEach(() => {
  localStorage.clear();
  surfaces.length = 0;
});

const draw = (component: () => JSX.Element) => {
  const host = document.createElement('div');
  render(component, host)();
  return host;
};

describe('stored placement', () => {
  it('is the right sidebar by default and for a value it does not know', async () => {
    expect(placementStore((await setup()).app).placement()).toBe('right');
    localStorage.setItem(KEY, 'floating');
    expect(placementStore((await setup()).app).placement()).toBe('right');
  });

  it('is read and written per vault on this device', async () => {
    localStorage.setItem(KEY, 'left');
    const store = placementStore((await setup()).app);
    expect(store.placement()).toBe('left');
    store.set('tab');
    expect(store.placement()).toBe('tab');
    expect(localStorage.getItem(KEY)).toBe('tab');
  });
});

describe('mounting', () => {
  it.each(['left', 'right', 'tab'] as AgentPlacement[])('registers the surface in the %s placement and removes it', async (placement) => {
    const { app, workspace, side } = await setup();
    const off = mountAgent(app, controller, placement);
    expect(side()).toBe(placement === 'tab' ? undefined : placement);
    const pane = workspace.paneList().find((p) => p.id === 'agent');
    if (pane) draw(pane.component);
    else draw(() => createComponent(workspace.viewDef(AGENT_VIEW)!.component, { leaf: null as never }));
    expect(surfaces).toEqual([{ controller, placement }]);
    off();
    expect([side(), workspace.viewDef(AGENT_VIEW)]).toEqual([undefined, undefined]);
  });

  it('points to the sidebar from a tab that a saved layout brought back', async () => {
    const { app, workspace } = await setup();
    mountAgent(app, controller, 'right');
    const host = draw(() => createComponent(workspace.viewDef(AGENT_VIEW)!.component, { leaf: null as never }));
    expect(surfaces).toEqual([]);
    expect(host.innerHTML).toBe('');
    const shown = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => createComponent(workspace.viewDef(AGENT_VIEW)!.component, { leaf: null as never }), shown);
    expect(shown.textContent).toContain('The agent is in the right sidebar');
    shown.querySelector('button')!.click();
    expect(workspace.sidebars.right).toMatchObject({ active: 'agent', open: true });
    dispose();
    shown.remove();
  });
});

describe('moving', () => {
  it('keeps the controller, shows the surface in its new place and closes the old tab', async () => {
    const { app, workspace, side, tabs } = await setup();
    const host = createAgentHost(app, controller);
    host.moveTo('left');
    expect(side()).toBe('left');
    expect(workspace.sidebars.left).toMatchObject({ active: 'agent', open: true });
    draw(workspace.paneList().find((p) => p.id === 'agent')!.component);

    host.moveTo('tab');
    expect(side()).toBeUndefined();
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].pinned()).toBe(true);
    draw(() => createComponent(workspace.viewDef(AGENT_VIEW)!.component, { leaf: tabs()[0] }));
    revealAgent(app);
    expect(tabs()).toHaveLength(1);

    host.moveTo('right');
    expect(tabs()).toHaveLength(0);
    expect(side()).toBe('right');
    expect(surfaces).toEqual([{ controller, placement: 'left' }, { controller, placement: 'tab' }]);
    expect(localStorage.getItem(KEY)).toBe('right');
    host.dispose();
    expect(side()).toBeUndefined();
  });

  it('opens notes beside the agent tab and still knows which note is open', async () => {
    const { app, workspace, tabs } = await setup();
    createAgentHost(app, controller).moveTo('tab');
    expect(noteInView(app)).toBeNull();
    await workspace.openFile('A.md');
    await workspace.openFile('B.md', { target: 'tab' });
    expect(tabs()).toHaveLength(1);
    revealAgent(app);
    expect(workspace.activeFile()).toBeNull();
    expect(noteInView(app)?.path).toBe('B.md');
  });

  it('names the tab that had the focus last, not one opened in the background or with the same note', async () => {
    const { app, workspace } = await setup();
    createAgentHost(app, controller).moveTo('tab');
    const editor = (path: string) => ({ path }) as never;
    const a = await workspace.openFile('A.md', { target: 'tab' });
    const twin = await workspace.openFile('A.md', { target: 'split-right' });
    a.editor = editor('A.md');
    twin.editor = editor('A.md');
    revealAgent(app);
    expect(noteInView(app)?.editor).toBe(twin.editor);
    await workspace.openFile('B.md', { target: 'tab', focus: false });
    expect(noteInView(app)).toEqual({ path: 'A.md', editor: twin.editor });
    workspace.setActiveLeaf(a);
    revealAgent(app);
    expect(noteInView(app)?.editor).toBe(a.editor);
    a.close();
    expect(noteInView(app)?.editor).toBe(twin.editor);
  });

  it('answers without a focus event only when one note is open', async () => {
    const { app, workspace } = await setup();
    createAgentHost(app, controller).moveTo('tab');
    await workspace.openFile('A.md', { target: 'tab', focus: false });
    expect(noteInView(app)?.path).toBe('A.md');
    await workspace.openFile('B.md', { target: 'tab', focus: false });
    expect(noteInView(app)).toBeNull();
  });
});

describe('startup stub', () => {
  afterEach(() => {
    delete (window as { tesseraNative?: unknown }).tesseraNative;
  });

  it('stands where the agent was put, and a move replaces it', async () => {
    localStorage.setItem(KEY, 'left');
    const native = { probe: async () => ({ provider: 'claude', found: true, git: true, sandbox: true, protectsExclusions: true }), realPaths: async () => [], checkpoint: {}, onEvent: () => () => {} };
    (window as { tesseraNative?: unknown }).tesseraNative = { agent: native };
    const { app, workspace, side, tabs } = await setup();
    const off = agentLazyFeature().setup(app) as () => void;
    expect(side()).toBe('left');
    expect(app.commands.get('agent:move-left')!.check!(true)).toBe(false);
    app.commands.execute('agent:move-tab');
    await vi.waitFor(() => expect(tabs()).toHaveLength(1), { timeout: 10_000 });
    expect(side()).toBeUndefined();
    expect(workspace.paneList()).toEqual([]);
    app.commands.execute('agent:move-right');
    expect([side(), tabs().length]).toEqual(['right', 0]);
    off();
    expect([side(), workspace.viewDef(AGENT_VIEW)]).toEqual([undefined, undefined]);
  }, 20_000);
});
