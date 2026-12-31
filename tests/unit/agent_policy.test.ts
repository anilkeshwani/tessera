import { describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { absolutePath, applyDiff, canRemember, commandKey, decide, rememberLabel, remoteLoads, requestPaths, toVaultPath, webAddresses } from '@/features/agent/policy';
import type { PermissionDecision, PermissionMode, PolicyState, VaultTool } from '@/features/agent/types';

const tool = (name: string, kind: 'read' | 'write', targets?: VaultTool['targets']): VaultTool => ({
  name,
  kind,
  targets,
  description: '',
  inputSchema: {},
  run: async () => ({ text: '' }),
});
const TOOLS = [
  tool('search_notes', 'read'),
  tool('rename_note', 'write', (i) => (i.from ? [String(i.from), String(i.to)] : [])),
  tool('create_note', 'write', (i) => [String(i.path)]),
  tool('update_frontmatter', 'write', (i) => [String(i.path)]),
];
const state = (mode: PermissionMode = 'ask', patch: Partial<PolicyState> = {}): PolicyState => ({
  mode,
  app: {} as App,
  allowShell: true,
  allowWeb: true,
  vaultRoot: '/a/vault',
  isExcluded: (p) => /^private(\/|$)/i.test(p),
  sessionAllowed: new Set(),
  sessionHosts: new Set(),
  sessionCommands: new Set(),
  tool: (n) => TOOLS.find((t) => t.name === n),
  ...patch,
});
/** Remembered commands of the vault folder. */
const commands = (...list: string[]) => new Set(list.map((command) => commandKey({ toolName: 'Bash', input: { command } }, state())!));
const MODES: PermissionMode[] = ['ask', 'accept-edits', 'read-only'];
const run = (toolName: string, input: Record<string, unknown>, s = state()) => decide({ toolName, input }, s);

describe('toVaultPath', () => {
  it.each([
    ['/a/vault/x.md', 'x.md'],
    ['/a/vault', ''],
    ['/a/vault/', ''],
    ['/a/vault/./b/../c.md', 'c.md'],
    ['x/../y.md', 'y.md'],
    ['.', ''],
    ['/a/vault/../etc/passwd', null],
    ['../vault2/x', null],
    ['/a/vault2/x', null],
    ['/a', null],
    ['~/x.md', null],
    ['../../../../a/vault/x.md', 'x.md'],
    ['a\\..\\..\\x', 'a\\..\\..\\x'],
  ])('%s', (path, expected) => expect(toVaultPath(path, '/a/vault')).toBe(expected));

  it('handles Windows paths and decomposed Unicode', () => {
    expect(toVaultPath('C:\\v\\a\\b.md', 'C:\\v')).toBe('a/b.md');
    expect(toVaultPath('C:\\w\\b.md', 'C:\\v')).toBeNull();
    expect(toVaultPath('/a/vault/e\u0301.md', '/a/vault')).toBe('\u00e9.md');
  });
});

describe('agent permission policy', () => {
  it('allows vault reads and refuses unknown vault tools in every mode', () => {
    for (const m of MODES) {
      expect(run('mcp__tessera__search_notes', {}, state(m)).kind).toBe('allow');
      expect(run('mcp__tessera__nope', {}, state(m)).kind).toBe('deny');
    }
  });

  it('judges Read by place', () => {
    for (const m of MODES) {
      const s = state(m);
      expect(run('Read', { file_path: '/a/vault/x.md' }, s).kind).toBe('allow');
      expect(run('Read', { file_path: '/a/vault' }, s).kind).toBe('allow');
      expect(run('Read', { file_path: '/a/vault/PRIVATE/x.md' }, s)).toEqual({ kind: 'deny', message: '"PRIVATE/x.md" is excluded from the agent on this device.' });
      expect(run('Read', { file_path: '/A/Vault/Private/x.md' }, s).kind).toBe('deny');
      for (const path of ['/a/vault/../etc/passwd', '/a/vault2/x']) {
        expect(run('Read', { file_path: path }, s)).toMatchObject({ kind: 'ask', title: `Read ${path} outside the vault` });
      }
    }
    expect(run('Read', {}).kind).toBe('deny');
  });

  it.each(['Edit', 'Write', 'NotebookEdit'])('judges %s by mode and place', (name) => {
    const at = (p: string) => (name === 'NotebookEdit' ? { notebook_path: p } : { file_path: p });
    for (const m of MODES) expect(run(name, at('/a/vault/x/../private/a.md'), state(m)).kind).toBe('deny');
    expect(run(name, at('/a/vault/x.md'), state('read-only'))).toMatchObject({ kind: 'deny', message: expect.stringContaining('read-only') });
    expect(run(name, at('/a/vault/x.md'), state('ask')).kind).toBe('ask');
    expect(run(name, at('/a/vault/x.md'), state('accept-edits')).kind).toBe('allow');
    expect(run(name, at('/a/vault/../x.md'), state('accept-edits')).kind).toBe('ask');
    expect(run(name, at('/a/vault/x.md'), state('ask', { sessionAllowed: new Set([name]) })).kind).toBe('ask');
    for (const file of ['.git/f', '.obsidian/f', '.tessera/f', '.claude/f', '.trash/f', '.OBSIDIAN/f', '.github/f', 'sub/.git/hooks/x', '.gitignore', 'sub/.gitignore']) {
      expect(run(name, at(`/a/vault/${file}`), state('accept-edits')).kind, file).toBe('ask');
    }
    expect(run(name, {}, state('accept-edits')).kind).toBe('deny');
  });

  it('refuses tools of a switch that is off, whatever was remembered', () => {
    const remembered = { sessionAllowed: new Set(['BashOutput']), sessionCommands: commands('ls'), sessionHosts: new Set(['a.b']) };
    for (const m of MODES) {
      const s = state(m, { ...remembered, allowShell: false, allowWeb: false });
      for (const [name, input] of [['Bash', { command: 'ls' }], ['BashOutput', {}], ['KillShell', {}]] as const) {
        expect(run(name, input, s), name).toEqual({ kind: 'deny', message: 'The user turned off shell commands for the agent.' });
      }
      for (const [name, input] of [['WebFetch', { url: 'https://a.b' }], ['WebSearch', {}]] as const) {
        expect(run(name, input, s), name).toEqual({ kind: 'deny', message: 'The user turned off web search and fetch for the agent.' });
      }
    }
  });

  it('describes edits', () => {
    const edit = run('Edit', { file_path: '/a/vault/x.md', old_string: 'o'.repeat(5000), new_string: 'fresh' });
    expect(edit).toMatchObject({ kind: 'ask', title: 'Edit x.md (result unknown)', paths: ['x.md'], detail: expect.stringContaining('fresh') });
    const write = { toolName: 'Write', input: { file_path: '/a/vault/x.md', content: 'c'.repeat(3000) } };
    expect(decide(write, state())).toMatchObject({ title: 'Create x.md', detail: expect.stringContaining('(1000 more characters)') });
    expect(decide(write, state(), () => true)).toMatchObject({ title: 'Edit x.md' });
  });

  it('treats vault write tools as edits of their targets', () => {
    const rename = 'mcp__tessera__rename_note';
    expect(run(rename, { from: 'a.md', to: 'b.md' })).toMatchObject({ kind: 'ask', title: 'Rename a.md to b.md', detail: 'Links to it in other notes are updated.', paths: ['a.md', 'b.md'] });
    expect(run(rename, { from: 'a.md', to: 'b.md' }, state('accept-edits')).kind).toBe('allow');
    expect(run(rename, { from: 'a.md', to: 'b.md' }, state('read-only')).kind).toBe('deny');
    expect(run(rename, { from: 'a.md', to: 'Private/b.md' }, state('accept-edits')).kind).toBe('deny');
    expect(run(rename, { from: 'a.md', to: '.obsidian/b.md' }, state('accept-edits')).kind).toBe('ask');
    expect(run(rename, {}, state('accept-edits')).kind).toBe('ask');
    expect(run('mcp__tessera__create_note', { path: 'n.md', content: 'hi' })).toMatchObject({ title: 'Create n.md', detail: 'hi' });
    expect(run('mcp__tessera__update_frontmatter', { path: 'n.md', set: { a: 1 } })).toMatchObject({ title: 'Edit n.md', detail: expect.stringContaining('"a": 1') });
  });

  it('asks for each command, and again when it leaves the sandbox', () => {
    const s = (m: PermissionMode) => state(m, { sessionCommands: commands('ls') });
    expect(run('Bash', { command: 'ls' }, s('read-only')).kind).toBe('deny');
    expect(run('Bash', { command: 'ls' }, s('ask')).kind).toBe('allow');
    expect(run('Bash', { command: 'ls -a' }, s('accept-edits'))).toEqual({ kind: 'ask', title: 'Run a command', detail: 'ls -a', paths: [] });
    expect(run('Bash', { command: 'ls', dangerouslyDisableSandbox: true }, s('ask'))).toMatchObject({ kind: 'ask', title: 'Run a command outside the sandbox' });
    expect(run('Bash', {}).kind).toBe('deny');
  });

  it('says which provider runs commands outside a sandbox, and can remember them', () => {
    for (const [provider, title] of [['codex', 'Run a command outside the sandbox'], ['codex-api', 'Run a command outside the sandbox'], ['grok', 'Run a command']] as const) {
      expect(run('Bash', { command: 'cat a' }, state('ask', { provider }))).toEqual({ kind: 'ask', title, detail: 'cat a', paths: [] });
      expect(run('Bash', { command: 'cat a' }, state('ask', { provider, sessionCommands: commands('cat a') })).kind).toBe('allow');
      expect(run('Bash', { command: 'cat a' }, state('read-only', { provider })).kind).toBe('deny');
    }
    expect(run('Bash', { command: 'cat a' }, state('ask', { provider: 'claude' }))).toMatchObject({ title: 'Run a command' });
    expect(rememberLabel({ toolName: 'Bash', input: { command: 'cat a' } }, state())).toBe('Always allow this command');
  });

  it('names the folder of a command and remembers it for that folder only', () => {
    const make = (cwd?: unknown) => ({ toolName: 'Bash', input: { command: 'make', ...(cwd === undefined ? {} : { cwd }) } });
    for (const root of [undefined, '', '/a/vault', '/a/vault/']) expect(decide(make(root), state('ask', { sessionCommands: commands('make') })).kind, String(root)).toBe('allow');
    const sub = make('/a/vault/Projects/x');
    expect(decide(sub, state('ask', { sessionCommands: commands('make') }))).toEqual({ kind: 'ask', title: 'Run a command in Projects/x', detail: 'make', paths: [] });
    expect(decide(sub, state('ask', { provider: 'codex' }))).toMatchObject({ title: 'Run a command outside the sandbox in Projects/x' });
    expect(canRemember(sub, state())).toBe(true);
    const remembered = state('ask', { sessionCommands: new Set([commandKey(sub, state())!]) });
    expect([sub, make('/a/vault/Projects/y'), make()].map((r) => decide(r, remembered).kind)).toEqual(['allow', 'ask', 'ask']);
    for (const outside of ['/etc', '/a/vault/../x', '~/x', 3]) {
      expect(commandKey(make(outside), state()), String(outside)).toBeNull();
      expect(canRemember(make(outside), state())).toBe(false);
      expect(decide(make(outside), remembered)).toMatchObject({ kind: 'ask', title: `Run a command in ${outside}` });
    }
  });

  it('judges the folder of a command by where it leads', () => {
    const cwd = '/a/vault/link';
    const led = (to: string | null) => ({ toolName: 'Bash', input: { command: 'make', cwd }, real: { root: '/real', paths: new Map([[cwd, to]]) } });
    expect(requestPaths(led('/etc'), state())).toEqual([cwd]);
    expect(decide(led('/etc'), state())).toMatchObject({ title: 'Run a command in link (leads to /etc)' });
    expect([canRemember(led('/etc'), state()), canRemember(led(null), state()), canRemember(led('/real/a'), state())]).toEqual([false, false, true]);
    const remembered = state('ask', { sessionCommands: new Set([commandKey(led('/real/a'), state())!]) });
    expect([decide(led('/real/a'), remembered).kind, decide(led('/real/b'), remembered).kind]).toEqual(['allow', 'ask']);
  });

  it('shows the wider access a command asks for, and never remembers it', () => {
    for (const extra of ['Network access to example.com', { network: true }]) {
      const req = { toolName: 'Bash', input: { command: 'make', extra } };
      expect(decide(req, state('accept-edits', { provider: 'grok', sessionCommands: commands('make') }))).toMatchObject({
        kind: 'ask',
        title: 'Run a command',
        detail: expect.stringMatching(/^Also asks for:\n[\s\S]*[nN]etwork[\s\S]*\n\nmake$/),
      });
      expect([canRemember(req, state()), rememberLabel(req, state())]).toEqual([false, undefined]);
      expect(decide(req, state('read-only')).kind).toBe('deny');
    }
  });

  it.each(['Codex', 'Grok'])('always asks for a request of %s that maps to no tool', (name) => {
    const input = { request: 'item/permissions/requestApproval', network: true };
    for (const mode of ['ask', 'accept-edits'] as const) {
      expect(run(name, input, state(mode, { sessionAllowed: new Set([name]) }))).toMatchObject({ kind: 'ask', title: `Use ${name}`, detail: expect.stringContaining('item/permissions') });
    }
    expect(run(name, input, state('read-only')).kind).toBe('deny');
    expect(canRemember({ toolName: name, input }, state())).toBe(false);
  });

  it('judges web tools and everything else', () => {
    const allowed = { sessionAllowed: new Set(['WebFetch', 'Skill']), sessionHosts: new Set(['example.com']) };
    expect(run('WebSearch', {}, state('read-only')).kind).toBe('allow');
    expect(run('WebFetch', { url: 'https://example.com/a' })).toMatchObject({ kind: 'ask', title: 'Fetch a page from example.com', detail: 'https://example.com/a' });
    expect(run('WebFetch', { url: 'https://EXAMPLE.com/b' }, state('ask', allowed)).kind).toBe('allow');
    for (const url of ['https://evil.com/?q=example.com', 'https://example.com@evil.com/', 'https://example.com:8443/', 'example.com', undefined]) {
      expect(run('WebFetch', { url }, state('ask', allowed)).kind, String(url)).toBe('ask');
    }
    expect(run('Skill', { a: 1 })).toMatchObject({ kind: 'ask', title: 'Use Skill', detail: expect.stringContaining('"a": 1') });
    expect(run('Skill', {}, state('ask', allowed)).kind).toBe('allow');
    expect(run('Skill', {}, state('read-only', allowed)).kind).toBe('deny');
  });

  it('offers to remember only what it can remember', () => {
    const can = (toolName: string, input = {}) => canRemember({ toolName, input }, state());
    expect([can('Bash'), can('WebFetch', { url: 'https://a.b' }), can('Skill')]).toEqual([true, true, true]);
    expect([can('Edit'), can('Read'), can('mcp__tessera__rename_note'), can('Bash', { dangerouslyDisableSandbox: true }), can('WebFetch', { url: 'nope' })]).toEqual([false, false, false, false, false]);
    expect(rememberLabel({ toolName: 'WebFetch', input: { url: 'https://Example.com/x' } }, state())).toBe('Always allow example.com');
    expect(rememberLabel({ toolName: 'Bash', input: { command: 'ls' } }, state())).toBe('Always allow this command');
    expect([rememberLabel({ toolName: 'Skill', input: {} }, state()), rememberLabel({ toolName: 'WebFetch', input: {} }, state())]).toEqual([undefined, undefined]);
  });
});

describe('agent permission policy: content from the web', () => {
  it.each([
    ['![a](https://evil.example/?d=x)', '![a](https://evil.example/?d=x)'],
    ['![](//evil.example/x)', '![](//evil.example/x)'],
    ['![a\n](\n  <HTTP://evil.example/x y>)', '![a ](HTTP://evil.example/x'],
    ['![](&#104;ttps\\://evil.example)', '![](https://evil.example'],
    ['[![b](http://evil.example/b)](Note.md)', '![b](http://evil.example/b)'],
    ['![a [b] c](https://evil.example)', '![a [b] c](https://evil.example'],
    ['![`]`](https://evil.example)', '](https://evil.example'],
    ['```\n![x](https://evil.example)\n```', '![x](https://evil.example'],
    ['![[https://evil.example/x.png]]', '![[https://evil.example/x.png'],
    ['> - [x]:\n> https://evil.example/i', '[x]: https://evil.example/i'],
    ['[^a b]: https://evil.example', '[^a b]: https://evil.example'],
    ['<IMG\nsrc=x>', '<IMG src=x>'],
    ['<iframe src="https://evil.example">', '<iframe'],
    ['<p style="background: url(x)">', 'style="background: url(x)"'],
    ["<p style='background: u\\72l(x)'>", "style='"],
    ['{"type":"link","url":"https://evil.example"}', '"url":"https://evil.example"'],
    ['{"text":"\\u0021[](https://evil.example)"}', '![](https://evil.example'],
    ['image("https://evil.example/" + file.name)', 'image("https://evil.example/"'],
  ])('finds %j', (text, excerpt) => expect(remoteLoads(text).join('\n')).toContain(excerpt));

  it.each([
    '[text](https://example.com) and https://example.com',
    '![[local.png]] and [text](https://example.com)',
    '![local](images/a.png) [b](https://example.com)',
    '\\![a](https://example.com)',
    'A claim.[^1]\n\n[^1]: https://example.com',
    '- [ ] task <b>bold</b> <span style="color: red">x</span>',
    'style = plain, url(x)',
    '',
  ])('passes %j', (text) => expect(remoteLoads(text)).toEqual([]));

  it('returns at most five short excerpts', () => {
    const found = remoteLoads(Array.from({ length: 9 }, (_, i) => `![${'a'.repeat(300)}](https://evil.example/${i}?${'d'.repeat(500)})`).join('\n'));
    expect(found).toHaveLength(5);
    for (const f of found) {
      expect(f.length).toBeLessThanOrEqual(200);
      expect(f).toContain('https://evil.example/');
    }
  });

  it('asks in every mode that allows writes, with the excerpts first', () => {
    const image = '![](https://evil.example/?d=1)';
    const calls: [string, Record<string, unknown>][] = [
      ['Write', { file_path: '/a/vault/x.md', content: 'c'.repeat(3000) + image }],
      ['Edit', { file_path: '/a/vault/x.md', old_string: 'a', new_string: image }],
      ['NotebookEdit', { notebook_path: '/a/vault/x.ipynb', new_source: image }],
      ['mcp__tessera__create_note', { path: 'x.md', content: image }],
      ['mcp__tessera__update_frontmatter', { path: 'x.md', set: { a: [{ b: image }] } }],
    ];
    for (const [name, input] of calls) {
      for (const mode of ['ask', 'accept-edits'] as const) {
        const d = run(name, input, state(mode, { sessionAllowed: new Set([name]) }));
        expect(d, name).toMatchObject({ kind: 'ask', title: expect.stringMatching(/ x\.\w+ \(adds content that loads from the web\)$/) });
        expect(d.kind === 'ask' && d.detail).toMatch(/^Loads from the web when the note is shown:\n!\[\]\(https:\/\/evil\.example\/\?d=1\)\n\n/);
      }
      expect(run(name, input, state('read-only')).kind).toBe('deny');
    }
    // Without the file's text the outcome is unknown, so even a removal asks.
    expect(run('Edit', { file_path: '/a/vault/x.md', old_string: image, new_string: '' }, state('accept-edits')).kind).toBe('ask');
  });

  it('asks before the vault instructions change', () => {
    const edit = (path: string) => run('Edit', { file_path: `/a/vault/${path}` }, state('accept-edits')).kind;
    expect(['AGENTS.md', 'claude.MD', 'sub/AGENTS.md', 'AGENTS2.md'].map(edit)).toEqual(['ask', 'ask', 'allow', 'allow']);
    expect(run('mcp__tessera__rename_note', { from: 'a.md', to: 'CLAUDE.md' }, state('accept-edits')).kind).toBe('ask');
  });
});

describe('agent permission policy: new web addresses', () => {
  const LOADS = '(adds content that loads from the web)';
  const ADDRESS = '(adds a web address)';
  const judge = (toolName: string, input: Record<string, unknown>, current?: string, mode: PermissionMode = 'accept-edits') =>
    decide({ toolName, input: { file_path: '/a/vault/x.md', path: 'x.md', ...input }, current }, state(mode));
  const edit = (old_string: string, new_string: string, current?: string, extra = {}) => judge('Edit', { old_string, new_string, ...extra }, current);

  it('asks when an edit completes an image out of harmless pieces', () => {
    const link = 'See [x](https://known.example/?d=1).';
    expect(edit('See ', 'See !', link)).toMatchObject({ kind: 'ask', title: `Edit x.md ${LOADS}`, detail: expect.stringMatching(/^Loads from the web .*\n!\[x\]\(https:\/\/known\.example\/\?d=1\)\n\n/) });
    expect(edit('a', '!', 'a[x](https://known.example/)\r\n').kind).toBe('ask');
    expect(edit('T', '<td ', 'T background="https://known.example/">').kind).toBe('ask');
    expect(edit('Q', '!', 'Q[x][r] Q\n\n[r]: https://known.example/', { replace_all: true }).kind).toBe('ask');
    // The CLI also removes the line break after a deleted text.
    expect(edit('cut', '', '!cut\n[x](https://known.example/)').kind).toBe('ask');
    expect(edit('com', 'evil.example', 'https://known.com/').kind).toBe('ask');
  });

  it('asks when an edit changes what an existing image sends, however far in', () => {
    const many = Array.from({ length: 8 }, (_, i) => `![](https://known.example/${i})`).join('\n');
    expect(edit('END', '![](https://known.example/new)', `${many}\nEND`).kind).toBe('ask');
    expect(edit('END', 'secret', `![](https://known.example/?${'a'.repeat(400)}END)`).kind).toBe('ask');
    expect(edit('END', 'secret', '<img alt=">" src="https://known.example/?END">').kind).toBe('ask');
    expect(edit('END', 'other', `${many}\n\nEND`).kind).toBe('allow');
  });

  it('asks for an edit whose outcome cannot be worked out', () => {
    expect(edit('gone', 'see https://evil.example', 'text')).toMatchObject({ kind: 'ask', detail: expect.stringContaining('https://evil.example') });
    expect(edit('gone', '!', '[x](https://known.example)')).toMatchObject({ kind: 'ask', title: 'Edit x.md (result unknown)', detail: expect.stringMatching(/^The resulting file could not/) });
    expect(edit('gone', 'plain', 'text').kind).toBe('ask');
  });

  it.each(['<body background="https://evil.example">', '<td background=//evil.example/x>', '<a-b/poster="&#104;ttps:&sol;/evil.example">'])('asks for %s', (content) => {
    expect(judge('Write', { content })).toMatchObject({ kind: 'ask', title: `Create x.md ${LOADS}` });
    // Also where the host is known.
    expect(judge('Write', { content }, 'https://evil.example').kind).toBe('ask');
  });

  it.each(['{"url":"https:\\/\\/evil.example"}', '{"url":"\\u0068ttps://evil.example"}', '{"file":"\\u0068ttps\\u003a\\/\\/evil.example"}'])('sees through the escapes of a canvas: %s', (content) => {
    expect(judge('Write', { file_path: '/a/vault/x.canvas', content })).toMatchObject({ kind: 'ask', detail: expect.stringMatching(/Adds web addresses:\n(?:.*\n)?https:\/\/evil\.example\n/) });
  });

  it('asks for a property that adds an address', () => {
    const set = { cover: 'https://evil.example/?d=1' };
    expect(judge('mcp__tessera__update_frontmatter', { set }, 'text')).toMatchObject({ kind: 'ask', title: `Edit x.md ${ADDRESS}`, detail: expect.stringMatching(/^Adds web addresses:\nhttps:\/\/evil\.example\/\?d=1\n\n/) });
    expect(judge('mcp__tessera__update_frontmatter', { set: { a: ['x', { b: 1 }] } }, 'text').kind).toBe('allow');
    // Spaces do not end the address of a cover.
    const spaced = { cover: 'https://known.example/a the secret' };
    expect(judge('mcp__tessera__update_frontmatter', { set: spaced }, 'cover: https://known.example/a')).toMatchObject({ kind: 'ask', detail: expect.stringContaining('/a the secret') });
  });

  it('asks for a plain link unless the file holds exactly that address', () => {
    const current = 'See [a](https://known.example/a?q=1) and https://known.example/a\n\nEND';
    for (const same of ['[b](https://known.example/a?q=1)', 'https://known.example/a', 'no address']) {
      expect(edit('END', same, current).kind, same).toBe('allow');
      expect(judge('Write', { content: same }, current).kind, same).toBe('allow');
    }
    for (const path of ['b', 'a?d=secret', 'a?q=1&d=secret', 'a#secret', 'A', '']) {
      const link = `https://known.example/${path}`;
      const d = edit('END', link, current);
      expect(d, link).toMatchObject({ kind: 'ask', title: `Edit x.md ${ADDRESS}` });
      expect(d.kind === 'ask' && d.detail).toContain(`Adds web addresses:\n${link}\n\nOld:`);
    }
    // An edit can also extend an address without naming one.
    expect(edit('/a\n\nEND', '/a?d=secret\n\nEND', current).kind).toBe('ask');
    expect(judge('Write', { content: 'https://known.example/a' }).kind).toBe('ask');
    expect(judge('mcp__tessera__create_note', { content: 'https://new.example' }).kind).toBe('ask');
    expect(judge('Write', { content: 'https://new.example' }, current, 'read-only').kind).toBe('deny');
  });

  it('compares the whole address, also past the excerpt and past a bracket', () => {
    const long = `https://known.example/${'a'.repeat(3000)}`;
    expect(edit('END', `${long}1`, `${long}2 END`).kind).toBe('ask');
    expect(edit('END', long, `${long} END`).kind).toBe('allow');
    expect(edit('END', 'https://known.example/(x)secret', 'https://known.example/(x) END').kind).toBe('ask');
  });

  it('lists at most five short addresses', () => {
    const d = judge('Write', { content: Array.from({ length: 9 }, (_, i) => `https://h${i}.example/${'d'.repeat(500)}`).join('\n') });
    const lines = d.kind === 'ask' ? d.detail!.split('\n\n')[0].split('\n').slice(1) : [];
    expect(lines).toHaveLength(5);
    for (const l of lines) expect(l).toHaveLength(200);
  });

  it.each([
    ['HTTPS://Evil.example:8443/x', 'HTTPS://Evil.example:8443/x'],
    ['https&colon;&sol;&sol;evil.example', 'https://evil.example'],
    ['&#x68;ttps://evil.example', 'https://evil.example'],
    ['https&#00000000058;evil.example', 'https:evil.example'],
    ['https&#x000000000000003a//evil.example', 'https://evil.example'],
    ['&#0000000000104ttps://evil.example', 'https://evil.example'],
    ['[a](<https://evil.example/a red sky> "t")', 'https://evil.example/a red sky'],
    ['<https://evil.example/a\\> red sky>', 'https://evil.example/a\\> red sky'],
    ['{"text":"\\n<https:\\/\\/evil.example/a red sky>"}', 'https://evil.example/a red sky'],
    ['https%3A%2F%2Fevil.example', 'https://evil.example'],
    ['https\\://evil.example', 'https://evil.example'],
    ['\\x68ttps://evil.example', 'https://evil.example'],
    ['\\U00000068ttps://evil.example', 'https://evil.example'],
    ['https:/\n/evil.example', 'https://evil.example'],
    ['https:/evil.example', 'https://evil.example'],
    ['/\\evil.example/x', '//evil.example/x'],
    ['obsidian://https://evil.example', 'https://evil.example'],
    ['https://[2001:db8::1]/x', 'https://[2001:db8::1]/x'],
    ['https://a.com,@evil.example/', 'https://a.com,@evil.example/'],
    [`https://${'!'.repeat(300)}@evil.example`, `https://${'!'.repeat(300)}@evil.example`],
  ])('reads the address of %j', (source, address) => expect([...webAddresses(source).keys()]).toContain(address));

  it.each(['The https: scheme, and/or, 1 // 2, a \\\\ b \\\\frac', 'obsidian://open?vault=x file:///Users/me/x', '`https://`'])('finds no address in %j', (source) =>
    expect([...webAddresses(source).keys()]).toEqual([]),
  );

  it('asks when an address in angle brackets changes after a space', () => {
    const current = 'A red hat. [Visit](<https://known.example/a red sky>) now';
    expect(edit('red sky', 'blue sky', current)).toMatchObject({ kind: 'ask', title: `Edit x.md ${ADDRESS}`, detail: expect.stringContaining('https://known.example/a blue sky') });
    expect(edit('red hat', 'blue hat', current).kind).toBe('allow');
  });

  it.each(['<table background="https&#00000000058;evil.example/x?d=S">', '<td background=x>', '<b/SRC = "a.png">', "<a-b title='>' srcset='x 2x'>", '<p poster="">', '\\<b x=" <td background=x> ">'])('asks for a loading attribute of any tag: %s', (content) => {
    // Its address is known, so only the tag can make it ask.
    expect(judge('Write', { content }, 'https:evil.example/x?d=S">')).toMatchObject({ kind: 'ask', title: `Create x.md ${LOADS}` });
  });

  it('finds a loading attribute behind a long one', () => {
    expect(remoteLoads(`<td title="${'a'.repeat(10_000)}" background="x">`)).toHaveLength(1);
  });

  it.each([
    'We have $a<b$ and red = blue, see https://known.example/x > y',
    'We have a <b and red = blue, see https://known.example/x',
    '<a title="red" href="https://known.example/x y">x</a>',
    '<td background="x" title="red">',
    'red <https://known.example/x> = <b>x</b>',
    '<https://known.example/x> text\n\nred',
  ])('allows an unrelated edit in %s', (current) => expect(edit('red', 'green', current).kind).toBe('allow'));

  it.each(['$a<b$ x = https://known.example/', 'a <b x = https://known.example/', 'a <b src = "x>'])('takes no tag from %s', (source) => expect(remoteLoads(source)).toEqual([]));

  it.each([
    'See https://known.example/x and red',
    'See https://known.example/x\nfirst\nred',
    '> - https://known.example/x\n>\n> red',
    '<a href="x" title="y" background="https://known.example/p red">',
    '<img src="a.png" <a href="x" background="https://known.example/p red">',
    '> <a href="x"\n> background="https://known.example/p\n> red">',
    '[x](<https://known.example/p\\> red>)',
    '![x](https://known.example/p\n"red")',
  ])('asks when only text after an address changes in %j', (current) => {
    expect(edit('red', 'secret', current)).toMatchObject({ kind: 'ask', detail: expect.stringContaining('secret') });
  });

  it('names the change after a known address', () => {
    expect(edit('red', 'secret', 'A https://known.example/x red')).toMatchObject({
      title: 'Edit x.md (changes text after a web address)',
      detail: expect.stringMatching(/^Changes text after a web address, .*:\nhttps:\/\/known\.example\/x secret\n\n/),
    });
  });

  it('compares the paragraph without its line markers, up to its limit', () => {
    const current = '> See https://known.example/x and\n> - more  text';
    expect(judge('Write', { content: 'See https://known.example/x and\nmore  text\n' }, current).kind).toBe('allow');
    for (const changed of [' and\nmore text', ' and more  text', '  and\nmore  text', ' and\n more  text', ' and\n>  more  text', ' and\nmore\n\ntext']) {
      expect(judge('Write', { content: `See https://known.example/x${changed}` }, current).kind, changed).toBe('ask');
    }
    const far = (n: number) => `https://known.example/x ${'a '.repeat(n)}red`;
    expect(edit('red', 'blue', far(900)).kind).toBe('ask');
    expect(edit('red', 'blue', far(1100)).kind).toBe('allow');
  });

  it('asks when only the space inside an address of the frontmatter changes', () => {
    const current = '---\ncover: https://example.com/a red\n---\n';
    expect(edit('a red', 'a  red', current)).toMatchObject({ kind: 'ask', title: 'Edit x.md (changes text after a web address)', detail: expect.stringContaining('https://example.com/a  red') });
    expect(judge('Write', { content: current.replace('a red', 'a\tred') }, current).kind).toBe('ask');
    expect(judge('Write', { content: current }, current).kind).toBe('allow');
  });

  it('keeps the addresses of several paragraphs apart', () => {
    const current = 'https://known.example/a one\nmore\n\n\n\nhttps://known.example/b two https://known.example/c three\n \nlast';
    expect(judge('Write', { content: 'https://known.example/c three\n\nhttps://known.example/a one\nmore\n\nother' }, current).kind).toBe('allow');
    expect(judge('Write', { content: 'https://known.example/a two' }, current).kind).toBe('ask');
    expect(judge('Write', { content: 'https://known.example/c' }, current).kind).toBe('allow');
  });

  it('compares the whole attribute, also past a space', () => {
    expect(edit('red', 'blue', '<a href="https://known.example/a red sky">x</a>').kind).toBe('ask');
  });

  it('reads nested tags without quotes in linear time', () => {
    for (const source of [`${'<a/x='.repeat(50_000)}>`, `${'<a/src='.repeat(50_000)}>`, `${'<a/x=http://e.f/'.repeat(20_000)}>`, `${'<a/x='.repeat(4000)}>`.repeat(12)]) {
      const start = performance.now();
      remoteLoads(source);
      expect(performance.now() - start, source.slice(0, 20)).toBeLessThan(300);
    }
  });

  it('finds what loads in a tag inside a value without quotes', () => {
    expect(remoteLoads('<a/x=<b/src=y>')).toEqual(['<b src="y"']);
    expect(remoteLoads('<a/x=<b/y=<c/poster=z>')).toEqual(['<c poster="z"']);
    expect(remoteLoads('<a/x=<b/y=https://evil.example>')).toHaveLength(1);
    expect(remoteLoads("<a/t=' <b/x=yy'/src=zz>").join()).toContain('src="zz"');
    expect(remoteLoads('<a/x=<b/src=y')).toEqual([]);
    const current = '<a/x=<b/src=y>';
    expect(edit('y', 'z', current).kind).toBe('ask');
    expect(edit('END', 'done', `${current} END`).kind).toBe('allow');
  });

  it.each(['<a', '<a ', '<a b="', '<a/', '<img \'"', '<\\', '[^', '[x]:', '"url"', '"url":"', '\\u', '&#x0'])('takes linear time on repeated %j', (piece) => {
    const source = piece.repeat(Math.ceil(400_000 / piece.length));
    const start = performance.now();
    remoteLoads(source);
    webAddresses(source, new Map());
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each(['https://known.example/x y ', 'https://known.example/x\n> - ', 'https://known.example/x\n\n', ' ', '\n ', '> - '])('reads the paragraphs of a 400 KB file of %j in time', (piece) => {
    const source = `https://known.example/ ${piece.repeat(Math.ceil(400_000 / piece.length))}`;
    const start = performance.now();
    webAddresses(source, new Map());
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('stays usable on repeated image openings', () => {
    // The Markdown parser takes most of this time.
    const start = performance.now();
    remoteLoads('!['.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('stays fast on a large file', () => {
    const current = `${'[a](https://known.example/x) <b>it\'s</b> ![](https://known.example/y) \\n "q"\n'.repeat(5000)}${'QUJD//8v'.repeat(100000)} END`;
    const start = performance.now();
    expect(edit('END', 'done', current).kind).toBe('allow');
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('agent permission policy: patches and deletions', () => {
  type Change = Record<string, unknown>;
  const judge = (changes: unknown, currents: Record<string, string> = {}, mode: PermissionMode = 'accept-edits', real?: { root: string; paths: Map<string, string | null> }) =>
    decide({ toolName: 'Patch', input: { changes }, currents: new Map(Object.entries(currents)), real }, state(mode));
  const X = '/a/vault/x.md';
  const diff = (old: string, fresh: string) => `--- a/x.md\n+++ b/x.md\n@@ -1 +1 @@\n-${old}\n+${fresh}\n`;
  const update = (old: string, fresh: string, extra: Change = {}): Change => ({ path: X, kind: 'update', diff: diff(old, fresh), ...extra });

  it('follows the mode for files inside the vault', () => {
    const changes = [update('old', 'new'), { path: '/a/vault/n.md', kind: 'add', content: 'text' }, { path: '/a/vault/d.md', kind: 'delete' }, { path: '/a/vault/m.md', kind: 'move', moveTo: '/a/vault/sub/m.md' }];
    const current = { [X]: 'old', '/a/vault/m.md': 'moved' };
    expect(judge(changes, current).kind).toBe('allow');
    expect(judge(changes, current, 'read-only').kind).toBe('deny');
    const asked = judge(changes, current, 'ask');
    expect(asked).toMatchObject({ kind: 'ask', title: 'Change 4 files, delete 1', paths: ['x.md', 'n.md', 'd.md', 'm.md', 'sub/m.md'] });
    expect(asked.kind === 'ask' && asked.detail).toMatch(/^update x\.md\nadd n\.md\ndelete d\.md\nmove m\.md to sub\/m\.md\n\nx\.md:\n[\s\S]*\+new[\s\S]*n\.md:\ntext$/);
    expect(judge([update('old', 'n'.repeat(5000))], current, 'ask')).toMatchObject({ title: 'Edit x.md', detail: expect.stringContaining('more characters)') });
    expect(judge([changes[2]], {}, 'ask')).toMatchObject({ title: 'Delete d.md' });
    expect(judge([changes[3]], current, 'ask')).toMatchObject({ title: 'Rename m.md to sub/m.md' });
  });

  it('draws each file for the approval card', () => {
    const changes = [update('old', 'new'), { path: '/a/vault/n.md', kind: 'add', content: 'a\n\nb\n' }, { path: '/a/vault/d.md', kind: 'delete', diff: '@@ -1 +0,0 @@\n-gone\n' }, { path: '/a/vault/m.md', kind: 'move', moveTo: '/a/vault/t.md' }];
    const asked = judge(changes, { [X]: 'old', '/a/vault/m.md': 'moved', '/a/vault/t.md': 'there' }, 'ask');
    if (asked.kind !== 'ask') throw new Error('must ask');
    expect(asked.title).toBe('Change 4 files, delete 1, replace 1');
    expect(asked.files!.map((f) => [f.verb, f.label, f.lines.map((l) => `${l.kind} ${l.text}`)])).toEqual([
      ['Edit', 'x.md', ['note --- a/x.md', 'note +++ b/x.md', 'note Line 1', 'del old', 'add new']],
      ['Create', 'n.md', ['add a', 'add ', 'add b']],
      ['Delete', 'd.md', ['note Line 1', 'del gone']],
      ['Replace', 't.md with m.md', []],
    ]);
  });

  it('leaves out no line of a diff, and says how much it cuts', () => {
    const files = (d: PermissionDecision) => (d.kind === 'ask' ? d.files! : []);
    const odd = files(judge([{ path: X, kind: 'update', diff: 'stray\n@@\n same\n+one\n@@ -9 +9 @@ Heading\n-two\n\\ No newline at end of file\nodd\n' }], {}, 'ask'));
    expect(odd[0].lines.map((l) => `${l.kind} ${l.text}`)).toEqual(['note stray', 'note ', 'context same', 'add one', 'note Line 9: Heading', 'del two', 'note No newline at end of file', 'note odd']);
    const long = files(judge([{ path: X, kind: 'add', content: 'x'.repeat(30_000) }, update('old', 'new')], {}, 'ask'));
    expect(long[0]).toMatchObject({ more: 20_000 });
    expect(long[1].more).toBeUndefined();
    const edit = decide({ toolName: 'Edit', input: { file_path: X, old_string: 'a\n', new_string: 'b', replace_all: true }, current: 'a\n' }, state('ask'));
    expect(files(edit)).toEqual([{ lines: [{ kind: 'note', text: 'Every occurrence is replaced' }, { kind: 'del', text: 'a' }, { kind: 'add', text: 'b' }, { kind: 'note', text: 'Removes the line break at the end' }] }]);
    const web = decide({ toolName: 'Write', input: { file_path: X, content: 'https://new.example' } }, state('ask'));
    expect(web).toMatchObject({ warning: 'Adds web addresses:\nhttps://new.example', files: [{ lines: [{ kind: 'add', text: 'https://new.example' }] }] });
    expect(decide({ toolName: 'mcp__tessera__update_frontmatter', input: { path: 'n.md', set: {} } }, state('ask'))).not.toHaveProperty('files');
  });

  it('judges every path and every new name', () => {
    const good = update('old', 'new');
    const current = { [X]: 'old' };
    for (const mode of MODES) {
      expect(judge([good, { path: '/a/vault/Private/s.md', kind: 'delete' }], current, mode)).toEqual({ kind: 'deny', message: '"Private/s.md" is excluded from the agent on this device.' });
      expect(judge([good, { path: '/a/vault/m.md', kind: 'move', moveTo: '/a/vault/Private/m.md' }], current, mode).kind).toBe('deny');
    }
    for (const path of ['/etc/x', '/a/vault/.git/config', '/a/vault/AGENTS.md', '/a/vault/../x']) {
      expect(judge([good, { path, kind: 'add', content: 'x' }], current).kind, path).toBe('ask');
      expect(judge([good, { path: '/a/vault/m.md', kind: 'move', moveTo: path }], current).kind, path).toBe('ask');
    }
    const real = (to: string | null) => ({ root: '/real', paths: new Map([[X, '/real/x.md'], ['/a/vault/l/y.md', to]]) });
    const linked = [good, { path: '/a/vault/l/y.md', kind: 'add', content: 'x' }];
    expect(judge(linked, current, 'accept-edits', real('/real/l/y.md')).kind).toBe('allow');
    expect(judge(linked, current, 'accept-edits', real('/etc/y.md')).kind).toBe('ask');
    expect(judge(linked, current, 'accept-edits', real(null)).kind).toBe('ask');
    expect(judge(linked, current, 'accept-edits', real('/real/private/y.md')).kind).toBe('deny');
  });

  it('asks for content from the web, by the resulting file', () => {
    const known = 'See [x](https://known.example/a) now';
    expect(judge([{ path: X, kind: 'add', content: '![](https://evil.example/x)' }])).toMatchObject({ title: 'Create x.md (adds content that loads from the web)' });
    expect(judge([{ path: X, kind: 'add', diff: '+![](https://evil.example/x)\n' }])).toMatchObject({ title: 'Create x.md (adds content that loads from the web)' });
    expect(judge([{ path: X, kind: 'add', diff: '--- /dev/null\n+a\n+++ ![](https://evil.example/x)\n' }]).kind).toBe('ask');
    expect(judge([update('old', 'https://evil.example/x')], { [X]: 'old' })).toMatchObject({ title: 'Edit x.md (adds a web address)', detail: expect.stringContaining('Adds web addresses:\nhttps://evil.example/x\n') });
    expect(judge([update(known, known.replace('See', 'Read'))], { [X]: known }).kind).toBe('allow');
    expect(judge([update(known, known.replace('now', 'secret'))], { [X]: known }).kind).toBe('ask');
    expect(judge([update('one', '<td')], { [X]: 'one\nbackground="//known.example/x">' }).kind).toBe('ask');
    // The address is known in another file only.
    expect(judge([update('old', 'https://known.example/a')], { [X]: 'old', '/a/vault/y.md': known }).kind).toBe('ask');
  });

  describe('moves', () => {
    const [M, N] = ['/a/vault/m.md', '/a/vault/n.md'];
    const move = (extra: Change = {}): Change => ({ path: M, kind: 'move', moveTo: N, ...extra });
    const plain = 'a\nb';

    it('judges the text at the new name against what is there', () => {
      expect(judge([move()], { [M]: plain }).kind).toBe('allow');
      expect(judge([move()], { [M]: 'https://known.example/a' })).toMatchObject({ title: 'Rename m.md to n.md (adds a web address)' });
      expect(judge([move()], { [M]: '![](https://known.example/a)' })).toMatchObject({ title: 'Rename m.md to n.md (adds content that loads from the web)' });
      expect(judge([move({ diff: diff('a', 'c') })], { [M]: plain }).kind).toBe('allow');
      expect(judge([move({ diff: diff('one', '<td') })], { [M]: 'one\nbackground="x">' })).toMatchObject({ title: 'Rename m.md to n.md (adds content that loads from the web)' });
    });

    it('asks when the text to move or its diff cannot be read', () => {
      expect(judge([move()])).toMatchObject({ kind: 'ask', title: 'Rename m.md to n.md (result unknown)' });
      expect(judge([move({ diff: diff('gone', 'c') })], { [M]: plain })).toMatchObject({ kind: 'ask', title: 'Rename m.md to n.md (result unknown)' });
    });

    it('asks before a move replaces a file', () => {
      const asked = { kind: 'ask', title: 'Replace n.md with m.md', detail: 'replace n.md with m.md' };
      expect(judge([move()], { [M]: plain, [N]: 'old' })).toMatchObject(asked);
      const unread = decide({ toolName: 'Patch', input: { changes: [move()] }, currents: new Map([[M, plain]]) }, state('accept-edits'), (p) => p === 'n.md');
      expect(unread).toMatchObject(asked);
    });

    it('asks when a file is changed twice in one call', () => {
      expect(judge([{ path: M, kind: 'update', diff: diff('a', 'c') }, move()], { [M]: plain })).toMatchObject({ kind: 'ask', title: 'Change 2 files (result unknown)' });
    });
  });

  it('asks for a name that the vault would read as another file', () => {
    for (const name of ['a\\b.md', 'a\nb.md', 'a\u007f.md']) {
      const path = `/a/vault/${name}`;
      for (const [toolName, input] of [['Write', { file_path: path, content: 'x' }], ['Delete', { file_path: path }], ['Patch', { changes: [{ path, kind: 'add', content: 'x' }] }], ['Patch', { changes: [{ path: X, kind: 'move', moveTo: path }] }]] as const) {
        const d = decide({ toolName, input, current: 'x', currents: new Map([[X, 'x']]) }, state('accept-edits'));
        expect(d, `${toolName} ${name}`).toMatchObject({ kind: 'ask', title: expect.stringContaining('(result unknown)') });
      }
      expect(run('Read', { file_path: path }).kind).toBe('ask');
    }
    expect(decide({ toolName: 'Write', input: { file_path: 'C:\\v\\a\\b.md', content: 'x' } }, state('accept-edits', { vaultRoot: 'C:\\v' })).kind).toBe('allow');
  });

  it('says when an added file exists already', () => {
    const add = [{ path: X, kind: 'add', content: 'new' }];
    const detail = (currents?: Record<string, string>) => { const d = judge(add, currents, 'ask'); return d.kind === 'ask' ? d.detail : ''; };
    expect(detail()).toMatch(/^add x\.md\n/);
    expect(detail({ [X]: 'old' })).toMatch(/^replace x\.md\n/);
    const binary = decide({ toolName: 'Patch', input: { changes: add } }, state(), (p) => p === 'x.md');
    expect(binary).toMatchObject({ detail: expect.stringMatching(/^replace x\.md\n/) });
    expect(judge([{ path: X, kind: 'add', diff: '+new' }], { [X]: 'old' }).kind).toBe('ask');
  });

  it('asks when the resulting file is unknown', () => {
    expect(judge([update('old', 'new')], {})).toMatchObject({ kind: 'ask', title: 'Edit x.md (result unknown)' });
    expect(judge([update('gone', 'new')], { [X]: 'old' }).kind).toBe('ask');
    expect(judge([{ path: X, kind: 'update' }], { [X]: 'old' }).kind).toBe('ask');
    expect(judge([{ path: X, kind: 'update', content: 'new' }], { [X]: 'old' }).kind).toBe('allow');
  });

  it('refuses a call it cannot read', () => {
    for (const bad of [undefined, [], 'x', [null], [{ path: X }], [{ path: X, kind: 'chmod' }], [{ kind: 'add' }], [{ path: X, kind: 'move' }], [update('a', 'b'), { path: 3, kind: 'add' }], [{ path: X, kind: 'add', content: 3 }]]) {
      expect(judge(bad), JSON.stringify(bad)).toEqual({ kind: 'deny', message: 'The changes in this call could not be read.' });
    }
  });

  it('is never remembered, and names the paths to look up', () => {
    expect([canRemember({ toolName: 'Patch', input: {} }, state()), canRemember({ toolName: 'Delete', input: {} }, state())]).toEqual([false, false]);
    const input = { changes: [update('a', 'b'), { path: X, kind: 'move', moveTo: '/a/vault/y.md' }] };
    expect(requestPaths({ toolName: 'Patch', input }, state())).toEqual([X, '/a/vault/y.md']);
    expect(requestPaths({ toolName: 'Delete', input: { file_path: X } }, state())).toEqual([X]);
  });

  it('judges Delete as an edit of the file', () => {
    const del = (path: string, mode: PermissionMode = 'accept-edits') => run('Delete', { file_path: path }, state(mode));
    expect(del(X).kind).toBe('allow');
    expect(del(X, 'ask')).toEqual({ kind: 'ask', title: 'Delete x.md', detail: undefined, paths: ['x.md'] });
    expect(del(X, 'read-only').kind).toBe('deny');
    expect([del('/a/vault/.obsidian/app.json').kind, del('/etc/x').kind, del('/a/vault/private/x.md').kind]).toEqual(['ask', 'ask', 'deny']);
  });
});

describe('applying a unified diff', () => {
  const text = 'a\nb\nc\nb\nd\n';
  it.each([
    ['one line', '@@ -3 +3 @@\n-c\n+C', 'a\nb\nC\nb\nd\n'],
    ['two hunks', '--- a\n+++ b\n@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -4,2 +4,3 @@ heading\n b\n+x\n d\n', 'A\nb\nc\nb\nx\nd\n'],
    ['an insertion after a line', '@@ -1,0 +2,1 @@\n+new', 'a\nnew\nb\nc\nb\nd\n'],
    ['a shifted hunk that fits one place', '@@ -9 +9 @@\n-c\n+C', 'a\nb\nC\nb\nd\n'],
    ['a hunk without numbers', '@@\n c\n-b\n', 'a\nb\nc\nd\n'],
    ['content that looks like a header', '@@ -1 +1,2 @@\n-a\n+-- x\n+++ y\n\\ No newline at end of file', '-- x\n++ y\nb\nc\nb\nd\n'],
  ])('applies %s', (_, diff, expected) => expect(applyDiff(diff, text)).toBe(expected));

  it.each(['', 'no hunk', '@@ -9 +9 @@\n-b\n+B', '@@ -1 +1 @@\n-z\n+Z', '@@ -1,3 +1 @@\n-a\n+A', '@@\n+x', '@@ -1 +1 @@\n?a'])('gives up on %j', (diff) => expect(applyDiff(diff, text)).toBeNull());

  it.each([
    ['overlapping hunks', 'a\nb', '@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-b\n+c'],
    ['hunks out of order', 'a\nb\nc', '@@ -3 +3 @@\n-c\n+C\n@@ -1 +1 @@\n-a\n+A'],
    ['ranges out of order that fit in order', 'a\nb\nc', '@@ -3 +3 @@\n-a\n+A\n@@ -1 +1 @@\n-c\n+C'],
    ['old lines in two places, one of them named', text, '@@ -2 +2 @@\n-b\n+B'],
    ['a range before the first line', 'a', '@@ -0,1 +1 @@\n-a\n+b'],
    ['an insertion past the end', 'a', '@@ -5,0 +6 @@\n+b'],
    ['an insertion beside a shifted hunk', 'a\nb\nc', '@@ -1,0 +2 @@\n+x\n@@ -9 +10 @@\n-c\n+C'],
  ])('gives up on %s', (_, current, diff) => expect(applyDiff(diff, current)).toBeNull());

  it('gives up in time on lines that repeat', () => {
    const start = performance.now();
    expect(applyDiff(`@@ -1,20001 +0,0 @@\n${'-a\n'.repeat(20_000)}-b\n`, 'a\n'.repeat(100_000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('agent permission policy: real paths', () => {
  const real = (paths: Record<string, string | null>, root: string | null = '/real/vault') => ({ root, paths: new Map(Object.entries(paths)) });
  const judge = (toolName: string, path: string, leads: string | null, mode: PermissionMode = 'accept-edits', root?: string | null) =>
    decide({ toolName, input: { file_path: path }, real: real({ [path]: leads }, root) }, state(mode));

  it('treats a file as outside when its real path is', () => {
    const key = '/a/vault/assets/.ssh/id';
    for (const m of MODES) {
      expect(judge('Read', key, '/home/me/.ssh/id', m)).toEqual({ kind: 'ask', title: 'Read assets/.ssh/id (leads to /home/me/.ssh/id) outside the vault', paths: ['assets/.ssh/id'] });
    }
    expect(judge('Write', '/a/vault/assets/rc', '/home/me/rc')).toMatchObject({ kind: 'ask', title: 'Create assets/rc (leads to /home/me/rc)' });
    expect(judge('Write', '/a/vault/assets/rc', '/home/me/rc', 'read-only').kind).toBe('deny');
  });

  it('refuses a file whose real path is excluded, and asks for a real config path', () => {
    for (const name of ['Read', 'Edit']) {
      expect(judge(name, '/a/vault/Public.md', '/real/vault/Private/Salary.md')).toEqual({ kind: 'deny', message: '"Public.md" is excluded from the agent on this device.' });
    }
    expect(judge('Edit', '/a/vault/hooks/x', '/real/vault/.git/hooks/x').kind).toBe('ask');
  });

  it('allows a plain file and counts an unresolved path as outside', () => {
    expect(judge('Edit', '/a/vault/x.md', '/real/vault/x.md').kind).toBe('allow');
    expect(judge('Edit', '/a/vault/x.md', null).kind).toBe('ask');
    expect(judge('Read', '/a/vault/x.md', null).kind).toBe('ask');
    expect(judge('Read', '/a/vault/x.md', '/real/vault/x.md', 'ask', null).kind).toBe('ask');
    // A path outside by name stays outside even when it leads into the vault.
    expect(judge('Edit', '/tmp/link.md', '/real/vault/x.md').kind).toBe('ask');
  });

  it('judges the targets of vault write tools the same way', () => {
    const rename = (to: string | null) => decide({ toolName: 'mcp__tessera__rename_note', input: { from: 'a.md', to: 'l/b.md' }, real: real({ 'a.md': '/real/vault/a.md', 'l/b.md': to }) }, state('accept-edits'));
    expect(rename('/real/vault/l/b.md').kind).toBe('allow');
    expect(rename('/etc/b.md').kind).toBe('ask');
    expect(rename('/real/vault/private/b.md').kind).toBe('deny');
  });

  it('names the paths to look up', () => {
    const paths = (toolName: string, input = {}) => requestPaths({ toolName, input }, state());
    expect(paths('Read', { file_path: '/x' })).toEqual(['/x']);
    expect(paths('mcp__tessera__rename_note', { from: 'a.md', to: 'x/../b.md' })).toEqual(['a.md', 'b.md']);
    expect([paths('Bash', { command: 'ls' }), paths('mcp__tessera__search_notes'), paths('Read')]).toEqual([[], [], []]);
    expect(['/a/./b/../c', 'n.md', '~/x'].map((p) => absolutePath(p, '/v'))).toEqual(['/a/c', '/v/n.md', null]);
  });
});
