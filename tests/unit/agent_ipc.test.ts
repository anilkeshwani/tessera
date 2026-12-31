// @vitest-environment node
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentCliInfo, AgentProcessEvent, AgentProvider, AgentStartOptions } from '@/platform/agentNative';

const tmp = vi.hoisted(() => ({ dir: '', packaged: false }));
vi.mock('electron', () => ({ app: { getPath: () => `${tmp.dir}/data`, on: () => {}, quit: () => {}, get isPackaged() { return tmp.packaged; } } }));

import { registerAgentIpc } from '../../electron/agent/ipc';
import { codexApiProvider, providers } from '../../electron/agent/providers';

const FIXTURES = path.resolve(__dirname, '../fixtures/agent');
const FAKE = path.join(FIXTURES, 'fake_claude.mjs');
const REFUSED = (name: string) => `${name} cannot be kept out of excluded or locked folders. Use Claude Code for this vault, or remove the exclusions.`;
const opts = (o: Partial<AgentStartOptions> = {}): AgentStartOptions => ({ vaultId: 'v', exclude: [], allowShell: false, allowWeb: false, readOnly: false, sandboxShell: true, systemPrompt: '', ...o });

describe('agent IPC', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const watchers = new Map<string, () => void>();
  const events: AgentProcessEvent[] = [];
  const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: (_: string, ev: AgentProcessEvent) => events.push(ev) });
  const call = <T>(channel: string, ...args: unknown[]) => Promise.resolve().then(() => handlers.get(channel)!({ sender }, ...args)) as Promise<T>;
  const probe = (provider?: AgentProvider, cliPath?: string) => call<AgentCliInfo>('agent:probe', cliPath, provider);

  beforeAll(() => {
    tmp.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ipc-'));
    fs.mkdirSync(path.join(tmp.dir, 'vault'));
    const register = (channel: string, fn: unknown) => void handlers.set(channel, fn as (...args: unknown[]) => unknown);
    registerAgentIpc({ handle: register as never, on: register as never, vaultRoot: () => path.join(tmp.dir, 'vault'), vaultRoots: () => [path.join(tmp.dir, 'vault')], watchers });
    vi.stubEnv('TESSERA_AGENT_CLI', FAKE);
    vi.stubEnv('TESSERA_AGENT_CLI_CODEX', path.join(tmp.dir, 'codex-stand-in'));
    vi.stubEnv('TESSERA_AGENT_CLI_GROK', path.join(tmp.dir, 'grok-stand-in'));
    for (const name of ['codex', 'grok']) fs.writeFileSync(path.join(tmp.dir, `${name}-stand-in`), `#!/bin/sh\necho "${name} stand-in"\n`, { mode: 0o755 });
  });
  afterAll(() => {
    for (const stop of watchers.values()) stop();
    vi.unstubAllEnvs();
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  });

  it('probes each provider with its own test program', async () => {
    expect(await probe()).toMatchObject({ provider: 'claude', protectsExclusions: true, found: true, path: FAKE });
    expect(await probe('codex')).toMatchObject({ provider: 'codex', protectsExclusions: false, found: true, version: 'codex stand-in' });
    expect(await probe('grok')).toMatchObject({ provider: 'grok', protectsExclusions: false, found: true, version: 'grok stand-in' });
    await expect(probe('other' as never)).rejects.toThrow('unknown agent provider');
  });

  it('ignores the test programs in a packaged app', async () => {
    tmp.packaged = true;
    try {
      expect(await probe('grok', '/nowhere/grok')).toMatchObject({ found: false, error: expect.stringContaining('/nowhere/grok') });
    } finally {
      tmp.packaged = false;
    }
  });

  it.each([['codex', 'Codex'], ['codex-api', 'Codex (API key)'], ['grok', 'Grok']] as const)('refuses to start %s with anything excluded', async (provider, name) => {
    await expect(call('agent:start', 1, opts({ provider, exclude: ['Private'] }))).rejects.toThrow(REFUSED(name));
    expect(events).toEqual([]);
  });

  it('starts Claude Code with exclusions', async () => {
    await call('agent:start', 2, opts({ exclude: ['Private'] }));
    await call('agent:write', 2, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'say: hello' }] } }));
    await vi.waitFor(() => expect(JSON.stringify(events)).toContain('hello'), { timeout: 5000 });
  });
});

describe('provider registry', () => {
  it('has the four providers, of which only Claude Code protects exclusions', () => {
    expect(Object.entries(providers).map(([id, p]) => [id, p.commands[0], p.protectsExclusions])).toEqual([
      ['claude', 'claude', true], ['codex', 'codex', false], ['codex-api', 'codex', false], ['grok', 'grok', false],
    ]);
  });

  it('needs the login of codex-api', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-api-'));
    const api = codexApiProvider(home);
    expect(api.unavailable!()).toBe('Set up codex-api first: ~/.codex-api/auth.json is missing.');
    fs.writeFileSync(path.join(home, 'auth.json'), '{}');
    expect(api.unavailable!()).toBeUndefined();
    const launch = await api.launch({ opts: opts(), vaultRoot: '/v', realRoot: '/v' });
    expect(launch.env).toMatchObject({ CODEX_HOME: home });
    fs.rmSync(home, { recursive: true });
  });
});
