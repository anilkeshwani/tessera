// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentStartOptions } from '@/platform/agentNative';
import { buildCliArgs, findCli, probeCli, resolveCli, sandboxAvailable, spillSettings } from '../../electron/agent/cli';
import { validateCheckpointId, validateProvider, validateRelPath, validateStartOptions } from '../../electron/agent/options';
import { claudeProvider } from '../../electron/agent/providers/claude';
import type { ProviderDefinition } from '../../electron/agent/providers/types';

const claude = claudeProvider();
const CLAUDE = { ...claude, name: 'Claude Code' };

const opts = (o: Partial<AgentStartOptions> = {}): AgentStartOptions => ({ vaultId: 'v', exclude: [], allowShell: false, allowWeb: false, readOnly: false, sandboxShell: false, systemPrompt: '', ...o });
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const lockRules = (...bases: string[]) => bases.flatMap((b) => ['age', 'tessera-lock'].flatMap((e) => [`Read(${b}/**/*.${e})`, `Edit(${b}/**/*.${e})`]));
const four = (p: string) => [`Read(${p})`, `Read(${p}/**)`, `Edit(${p})`, `Edit(${p}/**)`];
const trashRules = (...roots: string[]) => ['./.trash', ...roots.map((r) => `/${r}/.trash`)].flatMap(four);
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
      '--settings', JSON.stringify({ permissions: { deny: [...trashRules('/v'), ...lockRules('.', '//v')] } }),
      '--tools', 'Read,Edit,Write',
      '--disable-slash-commands',
    ]);
    expect(settings).toEqual({ permissions: { deny: [...trashRules('/v'), ...lockRules('.', '//v')] } });
  });

  it('adds the optional flags', () => {
    const resume = '0b6f3c1e-1111-2222-3333-444455556666';
    const { args } = buildCliArgs(opts({ model: 'sonnet', effort: 'high', resume, systemPrompt: 'Be brief.', allowShell: true, allowWeb: true }), '/v', { sandbox: false });
    expect(after(args, '--tools')).toBe('Read,Edit,Write,Bash,WebSearch,WebFetch');
    expect(args.slice(args.indexOf('--disable-slash-commands') + 1)).toEqual(['--append-system-prompt', 'Be brief.', '--model', 'sonnet', '--effort', 'high', '--resume', resume]);
  });

  it('denies each excluded path relative to the vault and by absolute path', () => {
    const { settings } = buildCliArgs(opts({ exclude: ['Private', 'a/b.md'] }), '/home/u/My Vault', { sandbox: true });
    expect(settings.permissions.deny).toEqual([
      ...four('./Private'), ...four('//home/u/My Vault/Private'), ...four('./a/b.md'), ...four('//home/u/My Vault/a/b.md'),
      ...trashRules('/home/u/My Vault'),
      ...lockRules('.', '//home/u/My Vault'),
    ]);
    expect(settings.sandbox).toBeUndefined();
  });

  it('sandboxes only when shell and setting agree, and pins its defaults', () => {
    for (const allowShell of [true, false]) {
      for (const sandboxShell of [true, false]) {
        const got = buildCliArgs(opts({ exclude: ['x'], allowShell, sandboxShell }), '/v', { sandbox: true });
        if (allowShell && sandboxShell) {
          expect(got.settings.sandbox).toEqual({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead: ['/v/x', '/v/.trash'] } });
        } else expect(got.settings.sandbox).toBeUndefined();
        expect(JSON.parse(after(got.args, '--settings'))).toEqual(got.settings);
      }
    }
  });

  it('fails closed when a sandbox is wanted and there is none', () => {
    expect(() => buildCliArgs(opts({ allowShell: true, sandboxShell: true }), '/v', { sandbox: false })).toThrow('bubblewrap');
    expect(() => buildCliArgs(opts({ exclude: ['x'], allowShell: true, sandboxShell: true }), '/x/[work]', { sandbox: true })).toThrow("vault's path");
    expect(() => buildCliArgs(opts({ exclude: ['x'], allowShell: true, sandboxShell: true }), '/x/work (1)', { sandbox: true })).not.toThrow();
    expect(() => buildCliArgs(opts({ exclude: ['x'] }), '/x/[work]', { sandbox: true })).not.toThrow();
    expect(buildCliArgs(opts({ allowShell: true }), '/v', { sandbox: false }).settings.sandbox).toBeUndefined();
    expect(() => buildCliArgs(opts({ sandboxShell: true }), '/v', { sandbox: false })).not.toThrow();
    expect(() => buildCliArgs(opts({ allowShell: true, sandboxShell: true, readOnly: true }), '/v', { sandbox: false })).not.toThrow();
  });

  it('keeps the trash from the agent with or without exclusions', () => {
    const { settings } = buildCliArgs(opts({ allowShell: true, sandboxShell: true }), '/link', { sandbox: true, aliases: ['/real'] });
    for (const rule of trashRules('/link', '/real')) expect(settings.permissions.deny).toContain(rule);
    expect(settings.sandbox!.filesystem.denyRead).toEqual(['/link/.trash', '/real/.trash']);
    expect(() => buildCliArgs(opts({ allowShell: true, sandboxShell: true }), '/x/[work]', { sandbox: true })).toThrow("vault's path");
  });

  it('has every web fetch asked of the app', () => {
    for (const readOnly of [true, false]) expect(buildCliArgs(opts({ allowWeb: true, readOnly }), '/v', { sandbox: true }).settings.permissions.ask).toEqual(['WebFetch']);
    expect(buildCliArgs(opts({ allowWeb: true, allowShell: true }), '/v', { sandbox: true }).settings.permissions.ask).toEqual(['Bash', 'WebFetch']);
  });

  it('asks before every shell command', () => {
    expect(buildCliArgs(opts({ allowShell: true }), '/v', { sandbox: true }).settings.permissions.ask).toEqual(['Bash']);
    expect(buildCliArgs(opts(), '/v', { sandbox: true }).settings.permissions.ask).toBeUndefined();
  });

  it('offers nothing that can change files in read-only mode', () => {
    for (const allowWeb of [true, false]) {
      const { args, settings } = buildCliArgs(opts({ readOnly: true, allowShell: true, sandboxShell: true, allowWeb }), '/v', { sandbox: true });
      expect(after(args, '--tools')).toBe(allowWeb ? 'Read,WebSearch,WebFetch' : 'Read');
      expect(settings.permissions.ask).toEqual(allowWeb ? ['WebFetch'] : undefined);
      expect(settings.sandbox).toBeUndefined();
    }
  });

  it('covers the real root, both Unicode forms and protected folders', () => {
    const { settings } = buildCliArgs(opts({ exclude: ['Caf\u00e9'], allowShell: true, sandboxShell: true }), '/link', { sandbox: true, aliases: ['/real'], protect: ['/data/agent-checkpoints'] });
    expect(settings.sandbox!.filesystem.denyRead).toEqual(['/link/Caf\u00e9', '/real/Caf\u00e9', '/link/Cafe\u0301', '/real/Cafe\u0301', '/link/.trash', '/real/.trash', '/data/agent-checkpoints']);
    for (const rule of ['Read(./Caf\u00e9/**)', 'Read(./Cafe\u0301/**)', 'Read(//real/Caf\u00e9)', 'Read(//data/agent-checkpoints/**)']) expect(settings.permissions.deny).toContain(rule);
  });

  it.each(['a(1).md', 'b)', 'c*', 'd?', 'e[1]', 'f]', 'g{', 'h}', 'i\\j'])('refuses to start when %s cannot be protected', (p) => {
    expect(() => buildCliArgs(opts({ exclude: [p] }), '/v', { sandbox: true })).toThrow(`"${p}"`);
  });

  it.each(['(x)', '[x]', '{x}', '*', '?', '\\'])('protects a vault whose folder name holds %s', (c) => {
    const { settings } = buildCliArgs(opts({ exclude: ['Priv'] }), `/v ${c}`, { sandbox: true });
    expect(settings.permissions.deny).toEqual([
      ...four('./Priv'), ...trashRules(), ...lockRules('.'),
    ]);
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
    ['cliPath', 'claude'], ['allowShell', 'true'], ['allowWeb', undefined], ['sandboxShell', 1], ['readOnly', 'false'], ['readOnly', undefined], ['vaultId', 2],
  ])('rejects %s = %j', (key, value) => {
    expect(() => validateStartOptions({ ...opts(), [key]: value })).toThrow(TypeError);
  });

  it('knows the providers, and Claude Code is the default', () => {
    expect(validateProvider(undefined)).toBe('claude');
    for (const provider of ['claude', 'codex', 'codex-api', 'grok'] as const) expect(validateStartOptions(opts({ provider })).provider).toBe(provider);
    for (const bad of ['gemini', '', null, 1, 'toString', '__proto__']) expect(() => validateStartOptions({ ...opts(), provider: bad })).toThrow(TypeError);
    // Only Claude Code takes the session id on its command line, as a UUID.
    expect(validateStartOptions(opts({ provider: 'grok', resume: 'sess_1.a:b' })).resume).toBe('sess_1.a:b');
    for (const resume of ['-x', 'a b', 'x'.repeat(200), '']) expect(() => validateStartOptions(opts({ provider: 'codex', resume }))).toThrow(TypeError);
    expect(() => validateStartOptions(opts({ provider: 'claude', resume: 'sess_1' }))).toThrow(TypeError);
  });

  it('checks paths and checkpoint ids', () => {
    expect(validateRelPath('.tessera/x.json')).toBe('.tessera/x.json');
    expect(() => validateRelPath('')).toThrow(TypeError);
    expect(validateCheckpointId('a'.repeat(40))).toHaveLength(40);
    for (const bad of ['HEAD', 'a'.repeat(39), `${'a'.repeat(40)}^`, '--all']) expect(() => validateCheckpointId(bad)).toThrow(TypeError);
  });
});

describe('finding the CLI', () => {
  const find = (files: string[], o: { cliPath?: string; pathEnv?: string } = {}) => findCli(CLAUDE, { home: '/home/u', exists: (p) => files.includes(p), ...o });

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
    const deps = { env: async () => ({ ...process.env }), git: async () => ({}), home: '/nowhere', platform: 'darwin' as const, vaultRoots: () => [] as string[] };
    expect(await probeCli(deps, 'claude', claude, fake)).toEqual({ provider: 'claude', protectsExclusions: true, found: true, path: fake, version: '0.0.0 (fake)', git: true, sandbox: true });
    expect(await probeCli(deps, 'claude', claude, '/nowhere/claude')).toMatchObject({ found: false });
    expect(await probeCli(deps, 'claude', claude, 7)).toMatchObject({ found: false, error: 'cliPath must be an absolute path' });
    expect((await probeCli({ ...deps, env: () => Promise.reject(new Error('no')), git: () => Promise.reject(new Error('no')) }, 'claude', claude)).found).toBe(false);
  });

  it('never runs a program from inside a vault, however it was found', async () => {
    const vault = path.join(tmp, 'vault');
    const bin = path.join(vault, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const ran = path.join(tmp, 'ran');
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
    const link = path.join(tmp, 'claude-link');
    fs.symlinkSync(path.join(bin, 'claude'), link);
    const alias = path.join(tmp, 'vault-alias');
    fs.symlinkSync(vault, alias);
    const vaultRoots = () => [path.join(tmp, 'gone'), alias];
    const found = [{ cliPath: path.join(bin, 'claude') }, { cliPath: link }, { pathEnv: bin }, { home: path.join(vault) }];
    fs.mkdirSync(path.join(vault, '.local/bin'), { recursive: true });
    fs.copyFileSync(path.join(bin, 'claude'), path.join(vault, '.local/bin/claude'));
    for (const o of found) expect(await resolveCli(CLAUDE, { home: '/nowhere', vaultRoots, ...o })).toMatchObject({ found: false, error: expect.stringContaining('inside a vault') });
    const deps = { env: async () => ({ PATH: bin }), git: async () => ({}), home: '/nowhere', platform: 'darwin' as const, vaultRoots };
    expect(await probeCli(deps, 'claude', claude)).toMatchObject({ found: false, error: expect.stringContaining('inside a vault') });
    expect(await probeCli(deps, 'claude', claude, link)).toMatchObject({ found: false });
    expect(fs.existsSync(ran)).toBe(false);
    expect(await resolveCli(CLAUDE, { home: '/nowhere', cliPath: link, vaultRoots: () => [] })).toEqual({ found: true, path: link });
  });

  const other = (more: Partial<ProviderDefinition> = {}): ProviderDefinition => ({ commands: ['one', 'two'], fallbacks: ['~/.one/bin', '/opt/bin'], versionArgs: ['version', '--short'], protectsExclusions: false, launch: () => ({ args: [] }), ...more });

  it('looks for the programs of any provider in their order', () => {
    const look = (files: string[], o: { cliPath?: string; pathEnv?: string } = {}) => findCli({ ...other(), name: 'Other' }, { home: '/home/$&', exists: (p) => files.includes(p), ...o });
    expect(look(['/a/two', '/opt/bin/one'], { pathEnv: '/a' })).toEqual({ found: true, path: '/opt/bin/one' });
    expect(look(['/home/$&/.one/bin/two'])).toEqual({ found: true, path: '/home/$&/.one/bin/two' });
    expect(look([])).toEqual({ found: false, error: 'Other was not found. Install it or set the path of the one program.' });
    expect(look([], { cliPath: '/x/one' })).toEqual({ found: false, error: 'No Other CLI at /x/one. Set an absolute path to the one program or clear the setting.' });
  });

  it('probes with the arguments of the provider, and says when it is not set up', async () => {
    const cli = path.join(tmp, 'other-cli');
    fs.writeFileSync(cli, '#!/bin/sh\necho "got $*"\n', { mode: 0o755 });
    const deps = { env: async () => ({ PATH: process.env.PATH }), git: async () => null, home: '/nowhere', platform: 'darwin' as const, vaultRoots: () => [] as string[] };
    expect(await probeCli(deps, 'grok', other(), cli)).toEqual({ provider: 'grok', protectsExclusions: false, found: true, path: cli, version: 'got version --short', git: false, sandbox: true });
    const missing = await probeCli({ ...deps, override: cli }, 'codex-api', other({ unavailable: () => 'Log in first.' }));
    expect(missing).toMatchObject({ provider: 'codex-api', found: false, error: 'Log in first.' });
    expect(await resolveCli({ ...other({ unavailable: () => 'Log in first.' }), name: 'Other' }, { cliPath: cli, home: '/nowhere', vaultRoots: () => [] })).toEqual({ found: false, error: 'Log in first.' });
    expect(await resolveCli({ ...other(), name: 'Other' }, { cliPath: cli, home: '/nowhere', vaultRoots: () => [tmp] })).toMatchObject({ found: false, error: expect.stringContaining('The Other CLI at') });
  });
});

describe('the Claude Code provider', () => {
  const ctx = (o: Partial<AgentStartOptions> = {}) => ({ opts: opts(o), vaultRoot: '/link', realRoot: '/real', env: { PATH: '/bin' }, dataDir: path.join(tmp, 'data') });

  it('builds the arguments of the CLI and needs no translator', async () => {
    const launch = await claude.launch(ctx({ exclude: ['Private'] }));
    expect(launch).toEqual({ args: buildCliArgs(opts({ exclude: ['Private'] }), '/link', { sandbox: true, aliases: ['/real'], protect: [path.join(tmp, 'data/agent-checkpoints')] }).args });
    await expect(claude.launch({ ...ctx(), dataDir: undefined })).rejects.toThrow('checkpoints');
  });

  it('removes only its own settings file afterwards', async () => {
    const exclude = Array.from({ length: 500 }, (_, i) => `folder-${i}/${'x'.repeat(100)}`);
    const [a, b] = [await claude.launch(ctx({ exclude })), await claude.launch(ctx({ exclude }))];
    const [fileA, fileB] = [after(a.args, '--settings'), after(b.args, '--settings')];
    expect(fs.existsSync(fileA)).toBe(true);
    a.cleanup!();
    a.cleanup!();
    expect([fs.existsSync(fileA), fs.existsSync(fileB)]).toEqual([false, true]);
  });
});
