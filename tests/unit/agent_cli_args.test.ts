// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentStartOptions } from '@/platform/agentNative';
import { buildCliArgs, findCli, probeCli, sandboxAvailable, spillSettings } from '../../electron/agent/cli';
import { validateCheckpointId, validateRelPath, validateStartOptions } from '../../electron/agent/options';

const opts = (o: Partial<AgentStartOptions> = {}): AgentStartOptions => ({ vaultId: 'v', exclude: [], allowShell: false, allowWeb: false, sandboxShell: false, systemPrompt: '', ...o });
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cli-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('buildCliArgs', () => {
  it('builds the base argument vector', () => {
    const { args, settings } = buildCliArgs(opts(), '/v', { sandbox: true });
    expect(args).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{"tessera":{"type":"sdk","name":"tessera"}}}',
      '--setting-sources', '',
      '--settings', '{"permissions":{"deny":["Edit(//v/**/*.age)","Edit(//v/**/*.tessera-lock)"]}}',
      '--tools', 'Read,Edit,Write',
      '--disable-slash-commands',
    ]);
    expect(settings).toEqual({ permissions: { deny: ['Edit(//v/**/*.age)', 'Edit(//v/**/*.tessera-lock)'] } });
  });

  it('adds the optional flags', () => {
    const resume = '0b6f3c1e-1111-2222-3333-444455556666';
    const { args } = buildCliArgs(opts({ model: 'sonnet', effort: 'high', resume, systemPrompt: 'Be brief.', allowShell: true, allowWeb: true }), '/v', { sandbox: false });
    expect(after(args, '--tools')).toBe('Read,Edit,Write,Bash,WebSearch,WebFetch');
    expect(args.slice(args.indexOf('--disable-slash-commands') + 1)).toEqual(['--append-system-prompt', 'Be brief.', '--model', 'sonnet', '--effort', 'high', '--resume', resume]);
  });

  it('denies each excluded path four ways', () => {
    const { settings } = buildCliArgs(opts({ exclude: ['Private', 'a/b.md'] }), '/home/u/My Vault', { sandbox: true });
    expect(settings.permissions.deny).toEqual([
      'Read(//home/u/My Vault/Private)', 'Read(//home/u/My Vault/Private/**)', 'Edit(//home/u/My Vault/Private)', 'Edit(//home/u/My Vault/Private/**)',
      'Read(//home/u/My Vault/a/b.md)', 'Read(//home/u/My Vault/a/b.md/**)', 'Edit(//home/u/My Vault/a/b.md)', 'Edit(//home/u/My Vault/a/b.md/**)',
      'Edit(//home/u/My Vault/**/*.age)', 'Edit(//home/u/My Vault/**/*.tessera-lock)',
    ]);
    expect(settings.sandbox).toBeUndefined();
  });

  it('sandboxes only when shell, setting and platform agree', () => {
    for (const allowShell of [true, false]) {
      for (const sandboxShell of [true, false]) {
        for (const sandbox of [true, false]) {
          const got = buildCliArgs(opts({ exclude: ['x'], allowShell, sandboxShell }), '/v', { sandbox });
          if (allowShell && sandboxShell && sandbox) {
            expect(got.settings.sandbox).toEqual({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyRead: ['/v/x'] } });
          } else expect(got.settings.sandbox).toBeUndefined();
          expect(JSON.parse(after(got.args, '--settings'))).toEqual(got.settings);
        }
      }
    }
  });

  it('covers the real root, both Unicode forms and protected folders', () => {
    const { settings } = buildCliArgs(opts({ exclude: ['Caf\u00e9'], allowShell: true, sandboxShell: true }), '/link', { sandbox: true, aliases: ['/real'], protect: ['/data/agent-checkpoints'] });
    expect(settings.sandbox!.filesystem.denyRead).toEqual(['/link/Caf\u00e9', '/real/Caf\u00e9', '/link/Cafe\u0301', '/real/Cafe\u0301', '/data/agent-checkpoints']);
    expect(settings.permissions.deny).toContain('Read(//data/agent-checkpoints/**)');
  });

  it.each(['a(1).md', 'b)', 'c*', 'd?', 'e[1]', 'f]', 'g{', 'h}', 'i\\j'])('refuses to start when %s cannot be protected', (p) => {
    expect(() => buildCliArgs(opts({ exclude: [p] }), '/v', { sandbox: true })).toThrow(`/v/${p}`);
  });

  it('refuses a vault folder that cannot be written in a rule only when something is excluded', () => {
    expect(() => buildCliArgs(opts({ exclude: ['a'] }), '/v (old)', { sandbox: true })).toThrow('/v (old)/a');
    expect(() => buildCliArgs(opts(), '/v (old)', { sandbox: true })).not.toThrow();
  });

  it('moves very long settings into a file', async () => {
    const exclude = Array.from({ length: 500 }, (_, i) => `folder-${i}/${'x'.repeat(100)}`);
    const { args, settings } = buildCliArgs(opts({ exclude }), '/v', { sandbox: true });
    const spilled = await spillSettings(args, tmp);
    expect(JSON.parse(fs.readFileSync(after(spilled, '--settings'), 'utf8'))).toEqual(settings);
    const short = buildCliArgs(opts(), '/v', { sandbox: true }).args;
    expect(await spillSettings(short, tmp)).toBe(short);
  });
});

describe('validation', () => {
  it('accepts good options and drops empty ones', () => {
    expect(validateStartOptions({ ...opts(), model: '', cliPath: '', extra: 1 })).toEqual(opts());
    expect(validateStartOptions(opts({ model: 'claude-fable-5-2[1m]', effort: 'low', exclude: ['a/b'], cliPath: '/bin/claude' })).model).toBe('claude-fable-5-2[1m]');
  });

  it.each([
    ['model', 'a b'], ['model', '--dangerously-skip-permissions'], ['model', 'x'.repeat(81)], ['model', 3],
    ['effort', 'max'], ['resume', 'abc'], ['systemPrompt', 'x'.repeat(32_001)], ['systemPrompt', undefined],
    ['exclude', 'a'], ['exclude', Array(501).fill('a')], ['exclude', ['/a']], ['exclude', ['a/../b']], ['exclude', ['a//b']],
    ['exclude', ['./a']], ['exclude', ['a/']], ['exclude', ['a\0']], ['exclude', ['x'.repeat(1001)]], ['exclude', [1]],
    ['cliPath', 'claude'], ['allowShell', 'true'], ['allowWeb', undefined], ['sandboxShell', 1], ['vaultId', 2],
  ])('rejects %s = %j', (key, value) => {
    expect(() => validateStartOptions({ ...opts(), [key]: value })).toThrow(TypeError);
  });

  it('checks paths and checkpoint ids', () => {
    expect(validateRelPath('.tessera/x.json')).toBe('.tessera/x.json');
    expect(() => validateRelPath('')).toThrow(TypeError);
    expect(validateCheckpointId('a'.repeat(40))).toHaveLength(40);
    for (const bad of ['HEAD', 'a'.repeat(39), `${'a'.repeat(40)}^`, '--all']) expect(() => validateCheckpointId(bad)).toThrow(TypeError);
  });
});

describe('finding the CLI', () => {
  const find = (files: string[], o: { cliPath?: string; pathEnv?: string } = {}) => findCli({ home: '/home/u', exists: (p) => files.includes(p), ...o });

  it('prefers the set path and does not fall back from a bad one', () => {
    expect(find(['/x/claude'], { cliPath: '/x/claude' })).toEqual({ found: true, path: '/x/claude' });
    expect(find(['/usr/local/bin/claude'], { cliPath: '/x/claude' }).found).toBe(false);
    expect(find(['claude'], { cliPath: 'claude' }).found).toBe(false);
  });

  it('searches PATH, skipping relative entries, then the known places in order', () => {
    expect(find(['/b/claude', '/usr/local/bin/claude'], { pathEnv: '.:/a:/b' })).toEqual({ found: true, path: '/b/claude' });
    expect(find(['claude', '/usr/local/bin/claude'], { pathEnv: '.' })).toEqual({ found: true, path: '/usr/local/bin/claude' });
    const known = ['/home/u/.local/bin/claude', '/home/u/.claude/local/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
    for (let i = 0; i < known.length; i++) expect(find(known.slice(i))).toEqual({ found: true, path: known[i] });
    expect(find([]).found).toBe(false);
  });

  it('reports the sandbox by platform', () => {
    expect(sandboxAvailable('darwin', '', () => false)).toBe(true);
    expect(sandboxAvailable('win32', '/a', () => true)).toBe(false);
    expect(sandboxAvailable('linux', '/a:/b', (p) => p === '/a/bwrap' || p === '/b/socat')).toBe(true);
    expect(sandboxAvailable('linux', '/a', (p) => p === '/a/bwrap')).toBe(false);
  });

  it('probes the version and never throws', async () => {
    const fake = path.resolve(__dirname, '../fixtures/agent/fake_claude.mjs');
    const deps = { env: async () => ({ ...process.env }), git: async () => ({}), home: '/nowhere', platform: 'darwin' as const };
    expect(await probeCli(deps, fake)).toEqual({ found: true, path: fake, version: '0.0.0 (fake)', git: true, sandbox: true });
    expect(await probeCli(deps, '/nowhere/claude')).toMatchObject({ found: false });
    expect(await probeCli(deps, 7)).toMatchObject({ found: false, error: 'cliPath must be a string' });
    expect((await probeCli({ ...deps, env: () => Promise.reject(new Error('no')), git: () => Promise.reject(new Error('no')) })).found).toBe(false);
  });
});
