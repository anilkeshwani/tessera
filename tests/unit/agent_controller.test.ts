// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { createAgentController, type AgentController } from '@/features/agent/controller';
import type { AgentCliInfo, AgentProvider, AgentStartOptions, NativeAgent } from '@/platform/agentNative';

const info = (provider: AgentProvider, version: string): AgentCliInfo => ({ provider, protectsExclusions: provider === 'claude', found: true, version, git: true, sandbox: true });

let open: AgentController | undefined;
afterEach(() => {
  open?.dispose();
  open = undefined;
  localStorage.clear();
});

const starts = vi.fn(async (_id: number, _opts: AgentStartOptions) => {});

async function setup(probe: NativeAgent['probe'], prefs?: unknown) {
  const fs = Object.assign(new MemoryFS('probes', {}), { vault: { id: 'v' }, absolutePath: () => '/v' });
  const vault = new Vault(fs);
  await vault.load();
  const app = { fs, vault, settings: new SettingsStore(fs), metadata: { on: () => () => {}, getCache: () => null }, ui: { notice: vi.fn() }, workspace: { activeFile: () => null, activeLeaf: () => null } } as unknown as App;
  if (prefs) app.settings.setData('agent', prefs);
  const native = { probe, start: starts, write: () => {}, symlinks: async () => [], checkpoint: { snapshot: async () => null }, onEvent: () => () => {}, stop: () => {}, realPaths: async (_: string, paths: string[]) => paths } as unknown as NativeAgent;
  return (open = createAgentController(app, native));
}

describe('agent controller: settings', () => {
  it('starts without a stored model name that is not valid, and says so', async () => {
    const c = await setup(async (_, provider = 'claude') => info(provider, '1'), { model: 'x'.repeat(90), effort: 'low' });
    await c.send('go');
    expect(starts).toHaveBeenCalledOnce();
    expect(starts.mock.calls[0][1]).toMatchObject({ effort: 'low' });
    expect(starts.mock.calls[0][1].model).toBeUndefined();
    expect(c.session()!.items.flatMap((i) => (i.kind === 'notice' ? [i] : []))).toMatchObject([{ level: 'info', text: "The model name in settings is not valid, so the provider's default is used." }]);
  });
});

describe('agent controller: providers', () => {
  it('looks for the selected program, and for all of them on request', async () => {
    const probe = vi.fn(async (cliPath?: string, provider: AgentProvider = 'claude') => info(provider, cliPath ?? 'found'));
    const c = await setup(probe);
    await vi.waitFor(() => expect(c.cli()?.provider).toBe('claude'));
    expect(probe.mock.calls).toEqual([[undefined, 'claude']]);
    c.consent.update({ provider: 'codex', cliPath: '/x/codex' });
    await vi.waitFor(() => expect(c.cli()).toEqual(info('codex', '/x/codex')));
    probe.mockClear();
    c.probeAll();
    // The path the user set is that of the selected provider only.
    expect(probe.mock.calls).toEqual([[undefined, 'claude'], ['/x/codex', 'codex'], [undefined, 'codex-api'], [undefined, 'grok']]);
    await vi.waitFor(() => expect(c.providerInfo('grok')?.found).toBe(true));
  });

  it('keeps the latest answer, and reports a probe that fails', async () => {
    const answers: ((i: AgentCliInfo) => void)[] = [];
    const probe = vi.fn(() => new Promise<AgentCliInfo>((resolve) => void answers.push(resolve)));
    const c = await setup(probe);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    c.recheck();
    answers[1](info('claude', 'new'));
    answers[0](info('claude', 'old'));
    await vi.waitFor(() => expect(c.cli()?.version).toBe('new'));
    probe.mockRejectedValueOnce(new Error('no bridge'));
    c.consent.update({ provider: 'grok' });
    await vi.waitFor(() => expect(c.cli()).toMatchObject({ provider: 'grok', protectsExclusions: false, found: false, error: 'no bridge' }));
  });
});
