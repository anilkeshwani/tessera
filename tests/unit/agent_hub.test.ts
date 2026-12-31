// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { AgentController } from '@/features/agent/controller';
import { createAgentHub, type AgentHub } from '@/features/agent/hub';
import type { AgentCliInfo, AgentProcessEvent, AgentProvider, AgentStartOptions, NativeAgent } from '@/platform/agentNative';

const info = (provider: AgentProvider, version: string): AgentCliInfo => ({ provider, found: true, version, git: true, sandbox: true });

let vaults = 0;
let open: AgentHub[] = [];
afterEach(() => {
  for (const hub of open) hub.dispose();
  open = [];
  localStorage.clear();
});

async function setup({ probe = async (_, provider = 'claude') => info(provider, '1'), prefs }: { probe?: NativeAgent['probe']; prefs?: unknown } = {}) {
  const root = `/hub-${vaults++}`;
  const fs = Object.assign(new MemoryFS('hub', { 'Private/s.md': '' }), { vault: { id: 'v' }, absolutePath: () => root });
  const vault = new Vault(fs);
  await vault.load();
  const app = { fs, vault, settings: new SettingsStore(fs), metadata: { on: () => () => {}, getCache: () => null }, ui: { notice: vi.fn(), confirm: vi.fn(async () => true) }, workspace: { activeFile: () => null, activeLeaf: () => null } } as unknown as App;
  if (prefs) app.settings.setData('agent', prefs);
  const listeners = new Set<(e: AgentProcessEvent) => void>();
  const emit = (e: AgentProcessEvent) => listeners.forEach((cb) => cb(e));
  /** The running processes by what they were started with. */
  const running = new Map<number, AgentStartOptions>();
  const start = vi.fn(async (id: number, opts: AgentStartOptions) => void running.set(id, opts));
  const exit = (id: number) => {
    if (running.delete(id)) emit({ type: 'exit', id, code: 0, signal: null });
  };
  const native = {
    probe,
    start,
    write: vi.fn(),
    stop: exit,
    onEvent: (cb: typeof emit) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    symlinks: async () => [],
    realPaths: async (_: string, paths: string[]) => paths,
    checkpoint: { snapshot: async () => null, changes: async () => [] },
  } as unknown as NativeAgent;
  const hub = createAgentHub(app, native);
  open.push(hub);
  const say = (provider: AgentProvider, message: object) => {
    const id = [...running].find(([, o]) => (o.provider ?? 'claude') === provider)![0];
    emit({ type: 'lines', id, lines: [JSON.stringify(message)] });
  };
  const answer = (provider: AgentProvider, text: string) => {
    say(provider, { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] }, parent_tool_use_id: null });
    say(provider, { type: 'result', subtype: 'success', is_error: false });
  };
  return { app, hub, native, start, running, exit, say, answer };
}

const said = (agent: AgentController) => agent.session()!.items.flatMap((i) => (i.kind === 'assistant' ? [i.text] : []));
const status = (agent: AgentController) => agent.session()!.status();

describe('several agents', () => {
  it('work at the same time, each with its own provider and answer', async () => {
    const { hub, running, answer } = await setup();
    const [one, two] = [hub.create('claude'), hub.create('codex')];
    await Promise.all([one.send('a'), two.send('b')]);
    expect([...running.values()].map((o) => o.provider)).toEqual(['claude', 'codex']);
    expect(hub.turnRunning()).toBe(true);
    answer('codex', 'from Codex');
    expect([status(one), status(two)]).toEqual(['running', 'idle']);
    expect(said(one)).toEqual([]);
    answer('claude', 'from Claude');
    expect([said(one), said(two)]).toEqual([['from Claude'], ['from Codex']]);
    // Each turn lasts until its last checkpoint is taken.
    await vi.waitFor(() => expect(hub.turnRunning()).toBe(false));
  });

  it('allow no revert until the process of a closed one has ended', async () => {
    const { hub, native, running, exit } = await setup();
    const agent = hub.create();
    await agent.send('go');
    native.stop = () => {};
    hub.close(agent);
    await expect(hub.revert(async () => 'done')).rejects.toThrow('while an agent is working');
    expect(hub.turnRunning()).toBe(true);
    exit([...running.keys()][0]);
    await vi.waitFor(() => expect(hub.turnRunning()).toBe(false));
    expect(await hub.revert(async () => 'done')).toBe('done');
  });

  it('do not end with the one that is closed or fails', async () => {
    const { hub, running, say } = await setup();
    const [one, two, three] = [hub.create('claude'), hub.create('codex'), hub.create('grok')];
    for (const agent of [one, two, three]) await agent.send('go');
    hub.close(two);
    expect(hub.agents()).toEqual([one, three]);
    say('grok', { type: 'result', subtype: 'error', is_error: true, result: 'broken' });
    expect([...running.values()].some((o) => o.provider === 'codex')).toBe(false);
    expect(status(one)).toBe('running');
  });

  it('shows why one more than the main process allows does not start', async () => {
    const { hub, start } = await setup();
    const [one, two] = [hub.create(), hub.create()];
    await one.send('go');
    start.mockRejectedValueOnce(new Error('A window can run at most 6 agents at once. Close one and try again.'));
    await expect(two.send('go')).rejects.toThrow('at most 6 agents');
    expect(status(one)).toBe('running');
  });

  it('follow a shared setting, also with a turn that has to stop for it', async () => {
    const { hub } = await setup();
    const agents = [hub.create('codex'), hub.create('codex-api')];
    for (const agent of agents) await agent.send('go');
    hub.consent.update({ allowWeb: false });
    expect(agents.map(status)).toEqual(['stopping', 'stopping']);
  });

  it('never hold one conversation twice', async () => {
    const { hub, answer } = await setup();
    const [one, two] = [hub.create(), hub.create()];
    await one.send('go');
    answer('claude', 'done');
    const id = one.conversation()!;
    await two.openConversation(id);
    expect(two.session()).toBeNull();
    await one.newConversation();
    await two.openConversation(id);
    expect([two.conversation(), said(two)]).toEqual([id, ['done']]);
  });

  it('keep the shown conversation and the one being opened, until the change is made or canceled', async () => {
    const { app, hub, answer } = await setup();
    const [one, two, three] = [hub.create(), hub.create(), hub.create()];
    const ids: string[] = [];
    for (const text of ['a', 'b']) {
      await one.send(text);
      answer('claude', `done ${text}`);
      ids.push(one.conversation()!);
      await one.newConversation();
    }
    const [a, b] = ids;
    await one.openConversation(a);
    await one.send('more');
    let decide = (_: boolean) => {};
    vi.mocked(app.ui.confirm).mockReturnValueOnce(new Promise((resolve) => (decide = resolve)));
    const opened = one.openConversation(b);
    await vi.waitFor(() => expect(app.ui.confirm).toHaveBeenCalledOnce());
    await two.openConversation(a);
    await three.openConversation(b);
    expect([two.session(), three.session(), one.has(a), one.has(b)]).toEqual([null, null, true, true]);
    decide(false);
    await opened;
    expect([one.session()!.id, one.has(b)]).toEqual([a, false]);
    await three.openConversation(b);
    expect(three.session()!.id).toBe(b);
  });
});

describe('the provider of an agent', () => {
  it('is its own, and the one chosen last is where the next agent starts', async () => {
    const { hub } = await setup();
    const [one, two] = [hub.create(), hub.create()];
    two.chooseProvider('grok');
    expect([one.provider(), two.provider(), hub.create().provider()]).toEqual(['claude', 'grok', 'grok']);
  });

  it('comes back with a saved conversation', async () => {
    const { hub, answer } = await setup();
    const [one, two] = [hub.create('codex'), hub.create('claude')];
    await one.send('go');
    answer('codex', 'done');
    const id = one.conversation()!;
    hub.close(one);
    await two.openConversation(id);
    expect(two.provider()).toBe('codex');
  });

  it('follows the default until a conversation starts', async () => {
    const { hub } = await setup();
    const [empty, busy] = [hub.create(), hub.create()];
    await busy.send('go');
    hub.chooseDefaultProvider('codex');
    expect([empty.provider(), busy.provider(), hub.consent.consent().provider]).toEqual(['codex', 'claude', 'codex']);
  });

  it('gets its own model, and says so when the stored name is not valid', async () => {
    const { hub, start } = await setup({ prefs: { models: { claude: 'opus', codex: 'x'.repeat(90) }, effort: 'low' } });
    const [one, two] = [hub.create('claude'), hub.create('codex')];
    await one.send('go');
    await two.send('go');
    expect(start.mock.calls.map(([, o]) => [o.model, o.effort])).toEqual([['opus', 'low'], [undefined, 'low']]);
    expect(two.session()!.items.flatMap((i) => (i.kind === 'notice' ? [i.text] : []))).toEqual(["The model name in settings is not valid, so the provider's default is used."]);
  });
});

describe('probes', () => {
  it('look for what is not known to be installed, each with its own path', async () => {
    const probe = vi.fn(async (cliPath?: string, provider: AgentProvider = 'claude') => ({ ...info(provider, cliPath ?? 'found'), found: provider !== 'grok' }));
    const { hub } = await setup({ probe });
    hub.probes.findMissing();
    hub.probes.findMissing();
    expect(probe.mock.calls.map(([, p]) => p)).toEqual(['claude', 'codex', 'codex-api', 'grok']);
    await vi.waitFor(() => expect(hub.probes.info('grok')?.found).toBe(false));
    probe.mockClear();
    hub.probes.findMissing();
    expect(probe.mock.calls).toEqual([[undefined, 'grok']]);
    hub.consent.update({ cliPaths: { codex: '/x/codex' } });
    await vi.waitFor(() => expect(hub.probes.info('codex')?.version).toBe('/x/codex'));
    expect(hub.probes.info('claude')?.version).toBe('found');
  });

  it('keep the latest answer, and report one that fails', async () => {
    const answers: ((i: AgentCliInfo) => void)[] = [];
    const probe = vi.fn(() => new Promise<AgentCliInfo>((resolve) => void answers.push(resolve)));
    const { hub } = await setup({ probe });
    hub.probes.recheck('claude');
    hub.probes.recheck('claude');
    answers[1](info('claude', 'new'));
    answers[0](info('claude', 'old'));
    await vi.waitFor(() => expect(hub.probes.info('claude')?.version).toBe('new'));
    probe.mockRejectedValueOnce(new Error('no bridge'));
    hub.probes.recheck('grok');
    await vi.waitFor(() => expect(hub.probes.info('grok')).toMatchObject({ found: false, error: 'no bridge' }));
  });
});
