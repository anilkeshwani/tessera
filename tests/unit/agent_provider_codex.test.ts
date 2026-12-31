// @vitest-environment node
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentStartOptions } from '@/platform/agentNative';
import { allowsCommands, codexArgs, codexProvider } from '../../electron/agent/providers/codex';
import { createCodexTranslator, type Grace } from '../../electron/agent/providers/codex_translator';
import { extraAccess, itemCall, patchChanges, plainCommand } from '../../electron/agent/providers/codex_items';
import type { Translator, TranslatorIo } from '../../electron/agent/providers/types';

const FAKE = path.resolve(__dirname, '../fixtures/agent/fake_codex.mjs');
const KNOWN_THREAD = '01a2cccd-661d-7e81-8277-a24b668c84cf';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Line = any;
type Decide = (request: Line) => Line | null;

const allow: Decide = (r) => ({ behavior: 'allow', updatedInput: r.input });
const deny: Decide = () => ({ behavior: 'deny', message: 'Not today.' });

describe('Codex provider', () => {
  let root: string;
  let log: string;
  let child: ChildProcessWithoutNullStreams | undefined;
  let translator: Translator;
  let out: Line[];
  let warnings: string;
  /** The answer to a vault tool call. Null leaves the call open. */
  let toolReply: Line | null;
  /** Lines of Codex the translator has handled. */
  let received: Line[];
  let grace: Grace | undefined;

  const context = (opts: Partial<AgentStartOptions> = {}) => ({
    vaultRoot: root,
    realRoot: root,
    env: { CODEX_HOME: path.join(root, '.codex-home') },
    opts: { vaultId: 'v', exclude: [], allowShell: true, allowWeb: false, readOnly: false, sandboxShell: false, systemPrompt: 'Be brief.', ...opts } as AgentStartOptions,
  });
  const write = (message: Line) => translator.rendererLine(JSON.stringify(message));
  const user = (text: string) => write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '' });
  const respond = (request_id: string, response: Line) => write({ type: 'control_response', response: { subtype: 'success', request_id, response } });

  async function start(opts: Partial<AgentStartOptions> = {}, decide: Decide = allow, env: Record<string, string> = {}): Promise<void> {
    const launch = await codexProvider().launch(context(opts));
    const proc = spawn(process.execPath, [FAKE, ...launch.args], { cwd: root, env: { ...process.env, FAKE_CODEX_LOG: log, ...env } });
    child = proc;
    const io: TranslatorIo = {
      toChild: (line) => void proc.stdin.write(`${line}\n`),
      warn: (text) => void (warnings += text),
      toRenderer: (line) => {
        const m = JSON.parse(line);
        out.push(m);
        if (m.type !== 'control_request') return;
        const { request } = m;
        if (request.subtype === 'can_use_tool') {
          const decision = decide(request);
          if (decision) queueMicrotask(() => respond(m.request_id, decision));
          return;
        }
        const { id, method, params } = request.message;
        if (method === 'tools/call' && !toolReply) return;
        const tools = [{ name: 'search_notes', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }];
        const reply = method === 'tools/list' ? { result: { tools } } : method === 'tools/call' ? toolReply : { result: {} };
        queueMicrotask(() => respond(m.request_id, { mcp_response: { jsonrpc: '2.0', id: id ?? 0, ...reply, params } }));
      },
    };
    translator = grace ? createCodexTranslator(io, context(opts), grace) : launch.translator!(io);
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      translator.childLine(line);
      received.push(JSON.parse(line));
    });
    translator.start();
    write({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: null } });
  }

  const until = <T>(find: () => T): Promise<NonNullable<T>> =>
    vi.waitFor(() => {
      const found = find();
      if (!found) throw new Error(`Not yet. Warnings: ${warnings} Lines: ${JSON.stringify(out.slice(-5))}`);
      return found as NonNullable<T>;
    }, { timeout: 5000, interval: 5 });
  const results = () => out.filter((m) => m.type === 'result');
  async function turn(text: string): Promise<Line> {
    const before = results().length;
    user(text);
    return until(() => results()[before]);
  }
  const sent = (method: string): Line[] =>
    fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => m.method === method).map((m) => m.params);
  const answers = (): Line[] => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => !m.method);
  const blocks = (type: string) => out.filter((m) => m.type === 'assistant' || m.type === 'user').flatMap((m) => m.message.content).filter((b: Line) => b.type === type);
  /** Ids of the turns Codex began. */
  const started = (): string[] => received.filter((m) => m.method === 'turn/started').map((m) => m.params.turn.id);
  const dropped = () => out.filter((m) => m.subtype === 'session_dropped').map((m) => m.session_id);
  const asked = () => out.filter((m) => m.request?.subtype === 'can_use_tool').map((m) => m.request);

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-codex-')));
    log = path.join(root, '.received.jsonl');
    out = [];
    warnings = '';
    received = [];
    grace = undefined;
    child = undefined;
    toolReply = { result: { content: [{ type: 'text', text: 'Found it' }], isError: false } };
  });
  afterEach(() => {
    vi.useRealTimers();
    translator?.dispose();
    child?.kill('SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('builds the launch from the options', async () => {
    const args = codexArgs(context());
    expect(args[0]).toBe('app-server');
    expect(args).toContain(`projects={${JSON.stringify(root)}={trust_level="untrusted"}}`);
    expect(args).toEqual(expect.arrayContaining(['approvals_reviewer="user"', 'features.hooks=false', 'features.plugins=false', 'features.multi_agent_v2=false', 'agents.enabled=false', 'web_search="disabled"']));
    expect(codexArgs(context({ allowWeb: true })).join(' ')).not.toContain('web_search');
    expect(codexProvider().protectsExclusions).toBe(false);
    expect((await codexProvider().launch(context())).env).toBeUndefined();
    expect((await codexProvider('/keys/codex').launch(context())).env).toEqual({ CODEX_HOME: '/keys/codex' });
    expect((await codexProvider('~/.codex-api').launch(context())).env).toEqual({ CODEX_HOME: path.join(os.homedir(), '.codex-api') });
  });

  it.each([
    [{ allowShell: false }, true],
    [{ readOnly: true }, true],
    [{}, false],
  ])('takes the shell tools away with %o: %s', (opts, off) => {
    const args = codexArgs(context(opts));
    for (const name of ['shell_tool', 'unified_exec']) expect(args.includes(`features.${name}=false`)).toBe(off);
  });

  it('shakes hands, registers the vault tools and streams a reply', async () => {
    await start({ model: 'some-model', effort: 'low' });
    const result = await turn('say: Hello there');
    expect(out[0]).toMatchObject({ type: 'control_response', response: { subtype: 'success', request_id: 'init' } });
    const [thread] = sent('thread/start');
    expect(thread).toMatchObject({
      cwd: root,
      sandbox: 'read-only',
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      model: 'some-model',
      config: { mcp_servers: { mine: { enabled: false }, 'with.dot': { enabled: false } } },
      dynamicTools: [{ type: 'function', name: 'search_notes', description: 'Search', inputSchema: { type: 'object' } }],
    });
    expect(thread.developerInstructions).toContain('Be brief.');
    expect(sent('turn/start')[0]).toMatchObject({ approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly', networkAccess: false }, effort: 'low' });

    const init = out.find((m) => m.subtype === 'init');
    expect(init).toMatchObject({ type: 'system', cwd: root, model: 'some-model', session_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const events = out.filter((m) => m.type === 'stream_event').map((m) => m.event);
    expect(events[0].type).toBe('message_start');
    expect(events.filter((e) => e.type === 'content_block_delta').map((e) => e.delta.text).join('')).toBe('Hello there');
    const whole = out.find((m) => m.type === 'assistant' && m.message.content[0]?.type === 'text');
    expect(whole.message).toMatchObject({ id: events[0].message.id, content: [{ type: 'text', text: 'Hello there' }] });
    expect(result).toMatchObject({ subtype: 'success', is_error: false, session_id: init.session_id, total_cost_usd: 0, usage: { input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 7 } });
  });

  it('keeps one thread for later turns and counts the tokens of each', async () => {
    await start();
    await turn('say: one');
    const second = await turn('say: two');
    expect(sent('thread/start')).toHaveLength(1);
    expect(sent('turn/start')).toHaveLength(2);
    expect(second.usage.output_tokens).toBe(7);
  });

  it('runs a command after the user allowed it', async () => {
    await start();
    await turn('run: echo hi');
    const [use] = blocks('tool_use');
    expect(use).toMatchObject({ name: 'Bash', input: { command: 'echo hi', cwd: root } });
    expect(asked()).toEqual([{ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi', cwd: root, description: 'Needs it' }, tool_use_id: use.id }]);
    expect(answers().at(-1).result).toEqual({ decision: 'accept' });
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: use.id, content: 'hi\n', is_error: false }]);
  });

  it('declines a command the user denied', async () => {
    await start({}, deny);
    const result = await turn('run: touch made.txt');
    expect(answers().at(-1).result).toEqual({ decision: 'decline' });
    expect(blocks('tool_result')[0]).toMatchObject({ content: 'Not today.', is_error: true });
    expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
    expect(result.subtype).toBe('success');
  });

  it('reports failed commands and cuts long output', async () => {
    await start();
    await turn('run: exit 3\nrun: head -c 30000 /dev/zero | tr "\\0" x');
    const [failed, long] = blocks('tool_result');
    expect(failed).toMatchObject({ is_error: true, content: 'The command failed with exit code 3.' });
    expect(long.is_error).toBe(false);
    expect(long.content.length).toBeLessThan(20_100);
  });

  it('asks about a file change with the files it touches', async () => {
    await start();
    await turn('patch: Out.md hello');
    const input = { changes: [{ path: path.join(root, 'Out.md'), kind: 'add', content: 'hello\n' }] };
    const [use] = blocks('tool_use');
    expect(use).toMatchObject({ name: 'Patch', input });
    expect(asked()).toEqual([{ subtype: 'can_use_tool', tool_name: 'Patch', input, tool_use_id: use.id }]);
    expect(blocks('tool_result')[0]).toMatchObject({ tool_use_id: use.id, is_error: false });
    expect(fs.readFileSync(path.join(root, 'Out.md'), 'utf8')).toBe('hello\n');
  });

  it('declines a file change the user denied', async () => {
    await start({}, deny);
    await turn('patch: Out.md hello');
    expect(answers().at(-1).result).toEqual({ decision: 'decline' });
    expect(blocks('tool_result')[0]).toMatchObject({ content: 'Not today.', is_error: true });
    expect(fs.existsSync(path.join(root, 'Out.md'))).toBe(false);
  });

  it('shows a patch it cannot read as a raw request', async () => {
    await start({}, deny);
    await turn('edit: [{"path":"a.md","kind":{"type":"odd"},"diff":""}]');
    expect(asked()[0]).toMatchObject({ tool_name: 'Codex', input: { request: 'item/fileChange/requestApproval' } });
    expect(answers().at(-1).result).toEqual({ decision: 'decline' });
  });

  it('runs a vault tool in the renderer', async () => {
    await start();
    await turn('tool: search_notes {"query":"x"}');
    const [use] = blocks('tool_use');
    expect(use).toMatchObject({ name: 'mcp__tessera__search_notes', input: { query: 'x' }, id: expect.stringMatching(/^toolu_/) });
    const call = out.find((m) => m.request?.message?.method === 'tools/call').request;
    expect(call).toMatchObject({ server_name: 'tessera', message: { jsonrpc: '2.0', params: { name: 'search_notes', arguments: { query: 'x' }, _meta: { 'claudecode/toolUseId': use.id } } } });
    expect(answers().at(-1).result).toEqual({ contentItems: [{ type: 'inputText', text: 'Found it' }], success: true });
    expect(blocks('tool_result')[0]).toEqual({ type: 'tool_result', tool_use_id: use.id, content: 'Found it', is_error: false });
    expect(asked()).toEqual([]);
  });

  it.each([
    ['a refusal', { result: { content: [{ type: 'text', text: 'The user denied this request.' }], isError: true } }, 'The user denied this request.'],
    ['an error', { error: { code: -32603, message: 'It broke' } }, 'It broke'],
  ])('passes on %s of a vault tool', async (_, reply, text) => {
    toolReply = reply;
    await start();
    await turn('tool: search_notes {"query":"x"}');
    expect(answers().at(-1).result).toEqual({ contentItems: [{ type: 'inputText', text }], success: false });
    expect(blocks('tool_result')[0]).toMatchObject({ content: text, is_error: true });
  });

  const COMMAND = 'item/commandExecution/requestApproval';
  const PATCH = 'item/fileChange/requestApproval';
  const send = (kind: 'note' | 'post' | 'raw' | 'late' | 'after', method: string, params: Line) => `${kind}: ${method} ${JSON.stringify(params)}`;
  const add = (file: string, text: string) => ({ path: file, kind: { type: 'add' }, diff: text });
  const startPatch = (changes: Line[]) => send('note', 'item/started', { item: { type: 'fileChange', id: 'x', changes, status: 'inProgress' } });
  const endPatch = (changes: Line[], status: string) => send('note', 'item/completed', { item: { type: 'fileChange', id: 'x', changes, status } });
  const decisions = () => answers().map((a) => a.result?.decision).filter(Boolean);
  const cancelled = () => out.filter((m) => m.type === 'control_cancel_request').map((m) => m.request_id);

  it('refuses wider permissions without asking', async () => {
    await start();
    const permissions = { network: { enabled: true }, fileSystem: { write: ['/etc'] } };
    const result = await turn(`${send('raw', 'item/permissions/requestApproval', { itemId: 'p', reason: 'Because', permissions })}`);
    expect(asked()).toEqual([]);
    expect(answers().at(-1).result).toEqual({ permissions: {}, scope: 'turn' });
    const [use] = blocks('tool_use');
    expect(use).toMatchObject({ name: 'Codex', input: { request: 'item/permissions/requestApproval', reason: 'Because', permissions } });
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: use.id, is_error: true, content: 'Codex asked for wider access (network access, write /etc) and the app refused.' }]);
    expect(result.subtype).toBe('success');
  });

  it.each([
    ['permissions', { additionalPermissions: { network: null, fileSystem: { write: ['/etc'] } } }, 'write /etc'],
    ['a network rule', { networkApprovalContext: { host: 'x.org', protocol: 'https' } }, 'network access to x.org over https'],
  ])('declines a command that carries %s, which accepting would grant', async (_, params, extra) => {
    await start();
    const result = await turn(send('raw', COMMAND, { itemId: 'c', kind: 'command', command: 'curl x', cwd: '/tmp', ...params }));
    expect(asked()).toEqual([]);
    expect(decisions()).toEqual(['decline']);
    expect(blocks('tool_use')[0]).toMatchObject({ name: 'Bash', input: { command: 'curl x', cwd: '/tmp', extra } });
    expect(blocks('tool_result')[0]).toMatchObject({ is_error: true, content: expect.stringContaining(extra) });
    expect(warnings).toContain(extra);
    expect(result.subtype).toBe('success');
  });

  it('uses the row a command with extra access has already', async () => {
    await start();
    const item = { type: 'commandExecution', id: 'c', command: 'ls', cwd: root };
    await turn([
      send('note', 'item/started', { item: { ...item, status: 'inProgress' } }),
      send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: root, additionalPermissions: { network: { enabled: true } } }),
      send('note', 'item/completed', { item: { ...item, status: 'declined' } }),
    ].join('\n'));
    expect(blocks('tool_use')).toHaveLength(1);
    expect(blocks('tool_result')).toHaveLength(1);
  });

  it('asks about a command whose extra permissions are empty and accepts it once', async () => {
    await start();
    await turn(send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: '/tmp', additionalPermissions: { network: null, fileSystem: null }, proposedExecpolicyAmendment: ['ls'] }));
    expect(asked()).toMatchObject([{ tool_name: 'Bash', input: { command: 'ls', cwd: '/tmp' } }]);
    expect(decisions()).toEqual(['accept']);
  });

  it('accepts a patch without the root it asks for', async () => {
    await start();
    await turn([startPatch([add('a.md', 'a')]), send('raw', PATCH, { itemId: 'x', grantRoot: '/' })].join('\n'));
    expect(asked()).toMatchObject([{ tool_name: 'Patch', input: { changes: [{ path: path.join(root, 'a.md'), kind: 'add', content: 'a' }] } }]);
    expect(decisions()).toEqual(['accept']);
  });

  it('does not show terminal input as a plain command', async () => {
    await start({}, deny);
    await turn(send('raw', COMMAND, { itemId: 'd', kind: 'writeStdin', command: 'y' }));
    expect(asked().map((r) => r.tool_name)).toEqual(['Codex']);
  });

  it.each([
    ['an update', (changes: Line[]) => send('note', 'item/fileChange/patchUpdated', { itemId: 'x', changes })],
    ['a second start', startPatch],
  ])('refuses a patch that changes while the user looks at it, by %s', async (_, change) => {
    await start({}, () => null);
    const [before, after] = [[add('a.md', 'a')], [add('a.md', 'b')]];
    const result = await turn([startPatch(before), send('post', PATCH, { itemId: 'x' }), change(before), change(after), endPatch(after, 'declined'), 'say: on'].join('\n'));
    const question = out.find((m) => m.request?.subtype === 'can_use_tool');
    expect(cancelled()).toEqual([question.request_id]);
    await until(() => decisions().length);
    respond(question.request_id, { behavior: 'allow' });
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: question.request.tool_use_id, is_error: true, content: 'The patch changed while it waited for approval, so it was refused.' }]);
    expect(result.subtype).toBe('success');
    await turn('say: next');
    expect(decisions()).toEqual(['decline']);
  });

  it('asks again in a new row when Codex asks about the changed patch', async () => {
    await start({}, (r) => (r.input.changes[0].content === 'b' ? { behavior: 'allow' } : null));
    const after = [add('a.md', 'b')];
    await turn([startPatch([add('a.md', 'a')]), send('post', PATCH, { itemId: 'x' }), startPatch(after), send('raw', PATCH, { itemId: 'x' }), endPatch(after, 'completed')].join('\n'));
    expect(decisions()).toEqual(['decline', 'accept']);
    const [first, second] = blocks('tool_use');
    expect(second.input.changes[0].content).toBe('b');
    expect(blocks('tool_result')).toMatchObject([{ tool_use_id: first.id, is_error: true }, { tool_use_id: second.id, is_error: false }]);
  });

  it('refuses a command that changes while the user looks at it', async () => {
    await start({}, () => null);
    const item = (command: string) => send('note', 'item/started', { item: { type: 'commandExecution', id: 'c', command, cwd: root, status: 'inProgress' } });
    await turn([item('ls'), send('post', COMMAND, { itemId: 'c', command: 'ls', cwd: root }), item('rm x')].join('\n'));
    await until(() => decisions().length);
    expect(decisions()).toEqual(['decline']);
    expect(cancelled()).toHaveLength(1);
    expect(blocks('tool_result')[0]).toMatchObject({ is_error: true, content: expect.stringContaining('changed while it waited') });
  });

  it('refuses a patch or command too large to review and goes on', async () => {
    await start();
    const big = 'x'.repeat(2 * 1024 * 1024);
    const changes = [add('big.md', big)];
    const result = await turn([startPatch(changes), send('raw', PATCH, { itemId: 'x' }), endPatch(changes, 'declined'), send('raw', COMMAND, { itemId: 'c', command: `echo ${big}`, cwd: root })].join('\n'));
    expect(asked()).toEqual([]);
    expect(decisions()).toEqual(['decline', 'decline']);
    expect(blocks('tool_use')[0].input).toEqual({ changes: [{ path: path.join(root, 'big.md'), kind: 'add' }] });
    expect(JSON.stringify(blocks('tool_use')).length).toBeLessThan(10_000);
    expect(blocks('tool_result').map((b: Line) => b.content)).toEqual(Array(2).fill('The change is too large to review, so it was refused.'));
    expect(result.subtype).toBe('success');
  });

  /** Makes a turn that ends show that no grace period ended it. */
  const NEVER: Grace = { error: 1e9, approval: 1e9 };
  const UNASKED = 'Codex ran a command without asking, so the turn was stopped.';

  it('stops the turn when a command ran without asking', async () => {
    await start();
    const result = await turn('unasked: echo hi\nhang');
    expect(asked()).toEqual([]);
    expect(sent('turn/interrupt')).toHaveLength(1);
    // The result carries the text already.
    expect(warnings).not.toContain(UNASKED);
    const [use] = blocks('tool_use');
    expect(use).toMatchObject({ name: 'Bash', input: { command: 'echo hi', cwd: root } });
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: use.id, content: UNASKED, is_error: true }]);
    expect(result).toMatchObject({ subtype: 'error_during_execution', is_error: true, errors: [UNASKED] });
    expect((await turn('say: next')).subtype).toBe('success');
  });

  it.each([
    ['prints something', [send('note', 'item/commandExecution/outputDelta', { itemId: 'c', delta: 'x' })]],
    ['stays without a request', []],
  ])('stops the turn while an unasked command still runs, once it %s', async (_, more) => {
    grace = { ...NEVER, approval: 1 };
    await start();
    const item = { type: 'commandExecution', id: 'c', command: 'sleep 99', cwd: root, status: 'inProgress' };
    expect(await turn([send('note', 'item/started', { item }), ...more, 'hang'].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED] });
    expect(sent('turn/interrupt')).toHaveLength(1);
    expect(blocks('tool_result')).toHaveLength(1);
  });

  it('stops the turn when a command runs although it was denied', async () => {
    await start({}, deny);
    const item = { type: 'commandExecution', id: 'c', command: 'ls', cwd: root, status: 'completed', exitCode: 0 };
    expect(await turn([send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: root }), send('note', 'item/completed', { item }), 'hang'].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED] });
  });

  const inits = () => out.filter((m) => m.subtype === 'init').map((m) => m.session_id);

  it.each([{}, { resume: KNOWN_THREAD }])('leaves the thread of an unasked command, started with %o', async (opts) => {
    await start(opts);
    await turn('say: one');
    const [first] = inits();
    const tainted = await turn('unasked: echo hi\nhang');
    const placeholder = inits().at(-1);
    expect(placeholder).not.toBe(first);
    expect(tainted.session_id).toBe(placeholder);
    // The renderer takes an init after the result for a new turn.
    expect(out.at(-1)).toBe(tainted);
    expect(warnings).toContain('starts a new Codex conversation');

    const next = await turn('say: next');
    expect(sent('thread/start')).toHaveLength('resume' in opts ? 1 : 2);
    expect(sent('thread/resume')).toHaveLength('resume' in opts ? 1 : 0);
    const thread = sent('turn/start').at(-1).threadId;
    expect(sent('turn/start').map((p) => p.threadId)).toEqual([first, first, thread]);
    expect([first, placeholder]).not.toContain(thread);
    expect(inits().at(-1)).toBe(thread);
    expect(next).toMatchObject({ subtype: 'success', session_id: thread });
    await turn('say: more');
    expect(sent('turn/start').at(-1).threadId).toBe(thread);
  });

  it.each([
    ['ran', { status: 'completed', exitCode: 0 }, 2],
    ['never ran', { status: 'failed', exitCode: null }, 1],
  ])('after the user stopped the turn, a command that %s decides about the thread', async (_, end, threads) => {
    await start({}, () => null);
    const item = { type: 'commandExecution', id: 'c', command: 'ls', cwd: root };
    user([send('note', 'item/started', { item: { ...item, status: 'inProgress' } }), send('post', COMMAND, { itemId: 'c', command: 'ls', cwd: root }), send('late', 'item/completed', { item: { ...item, ...end } })].join('\n'));
    await until(() => asked().length);
    write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
    expect(await until(() => results()[0])).toMatchObject({ is_error: false });
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(threads);
  });

  const command = { type: 'commandExecution', id: 'c', command: 'ls', cwd: '.', status: 'inProgress' };
  const startCommand = send('note', 'item/started', { item: command });
  const interrupt = () => write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });

  it.each([
    ['finishes', 'item/completed', { item: { ...command, status: 'completed', exitCode: 0 } }],
    ['fails', 'item/completed', { item: { ...command, status: 'failed', exitCode: 1 } }],
    ['prints', 'item/commandExecution/outputDelta', { itemId: 'c', delta: 'x' }],
    ['starts', 'item/started', { item: command }],
  ])('leaves the thread when an unasked command %s between turns', async (_, method, params) => {
    await start();
    const { session_id } = await turn(`say: one\n${send('after', method, params)}`);
    await until(() => warnings.includes(UNASKED));
    // The renderer forgets the thread, so a later process cannot resume it.
    expect(dropped()).toEqual([session_id]);
    // Anything else would look like a turn to the renderer.
    expect(out.slice(-2)).toMatchObject([{ type: 'result', subtype: 'success' }, { subtype: 'session_dropped' }]);
    expect(await turn('say: next')).toMatchObject({ subtype: 'success' });
    expect(sent('thread/start')).toHaveLength(2);
    expect(warnings.split(UNASKED)).toHaveLength(2);
  });

  it('keeps the thread when a command was declined between turns', async () => {
    await start();
    await turn(`say: one\n${send('after', 'item/completed', { item: { ...command, status: 'declined' } })}`);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(1);
    expect(warnings).not.toContain(UNASKED);
  });

  it('sends a waiting message to a new thread when an unasked command shows up before it is sent', async () => {
    await start();
    user('hang');
    await until(() => sent('turn/start').length);
    const { threadId } = sent('turn/start')[0];
    const turnId = await until(() => started().at(-1));
    user('say: next');
    translator.childLine(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } }));
    translator.childLine(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { ...command, status: 'completed', exitCode: 0 } } }));
    expect(await until(() => results()[1])).toMatchObject({ subtype: 'success' });
    expect(warnings).toContain(UNASKED);
    expect(sent('turn/start')).toHaveLength(2);
    expect(sent('turn/start')[1].threadId).not.toBe(threadId);
    expect(inits().at(-1)).toBe(sent('turn/start')[1].threadId);
  });

  it('stops the next turn when an unasked command of an earlier one finishes during it', async () => {
    await start();
    await turn('say: one');
    const late = send('note', 'item/completed', { turnId: 'earlier', item: { ...command, status: 'completed', exitCode: 0 } });
    expect(await turn(`${late}\nhang`)).toMatchObject({ is_error: true, errors: [UNASKED] });
    expect(sent('turn/interrupt')).toHaveLength(1);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('fails a turn that ends within the grace period while an unasked command runs', async () => {
    grace = NEVER;
    await start();
    const result = await turn(startCommand);
    expect(result).toMatchObject({ is_error: true, errors: [UNASKED] });
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: blocks('tool_use')[0].id, content: UNASKED, is_error: true }]);
    expect(warnings).not.toContain(UNASKED);
    expect(result.session_id).toBe(inits().at(-1));
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it.each([
    ['still runs', 'hang'],
    ['prints and still runs', send('late', 'item/commandExecution/outputDelta', { itemId: 'c', delta: 'x' })],
  ])('leaves the thread when the user stops a turn whose unasked command %s', async (_, end) => {
    await start();
    user(`${startCommand}\n${end}`);
    await until(() => blocks('tool_use').length);
    interrupt();
    expect(await until(() => results()[0])).toMatchObject({ is_error: false });
    expect(blocks('tool_result')).toMatchObject([{ content: UNASKED, is_error: true }]);
    expect(warnings.split(UNASKED)).toHaveLength(2);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  const askCommand = send('post', COMMAND, { itemId: 'c', command: 'ls', cwd: '.' });

  it.each([
    ['says nothing more', [], 1],
    ['fails without an exit code', [send('after', 'item/completed', { item: { ...command, status: 'failed', exitCode: null } })], 1],
    ['prints', [send('after', 'item/commandExecution/outputDelta', { itemId: 'c', delta: 'x' })], 2],
    ['completes', [send('after', 'item/completed', { item: { ...command, status: 'completed', exitCode: 0 } })], 2],
  ])('after Stop during an open approval, a command that %s decides about the thread', async (_, after, threads) => {
    await start({}, () => null);
    user([startCommand, ...after, askCommand, 'hang'].join('\n'));
    await until(() => asked().length);
    interrupt();
    expect(await until(() => results()[0])).toMatchObject({ is_error: false });
    // The second turn shows that a command without a final status does not count against later turns.
    for (const text of ['say: two', 'say: three']) expect(await turn(text)).toMatchObject({ subtype: 'success' });
    expect(sent('thread/start')).toHaveLength(threads);
    expect(warnings.split(UNASKED)).toHaveLength(threads);
  });

  it('still watches a stopped command during the next turn', async () => {
    await start({}, () => null);
    user([startCommand, askCommand, 'hang'].join('\n'));
    await until(() => asked().length);
    interrupt();
    await until(() => results()[0]);
    const print = send('note', 'item/commandExecution/outputDelta', { turnId: 'earlier', itemId: 'c', delta: 'x' });
    expect(await turn(`${print}\nhang`)).toMatchObject({ is_error: true, errors: [UNASKED] });
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('keeps the thread when the approval request arrives after Stop', async () => {
    await start();
    user(`${startCommand}\nhang`);
    await until(() => blocks('tool_use').length);
    const { threadId } = sent('turn/start')[0];
    interrupt();
    translator.childLine(JSON.stringify({ id: 'r', method: COMMAND, params: { threadId, turnId: started()[0], itemId: 'c', command: 'ls', cwd: '.' } }));
    await until(() => results()[0]);
    await turn('say: next');
    expect(asked()).toEqual([]);
    expect(sent('thread/start')).toHaveLength(1);
    expect(warnings).not.toContain(UNASKED);
  });

  it('keeps the thread when a denied command has no final status', async () => {
    await start({}, deny);
    expect(await turn(`${startCommand}\n${send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: '.' })}`)).toMatchObject({ subtype: 'success' });
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(1);
    expect(warnings).not.toContain(UNASKED);
  });

  it('leaves the thread when a command changed after its request and Codex did not ask again', async () => {
    await start({}, () => null);
    const changed = send('note', 'item/started', { item: { ...command, command: 'rm x' } });
    expect(await turn([startCommand, askCommand, changed].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED] });
  });

  it('keeps the thread when an approved command finishes after the user stopped its turn', async () => {
    await start();
    user([
      startCommand,
      send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: '.' }),
      send('after', 'item/commandExecution/outputDelta', { itemId: 'c', delta: 'x' }),
      send('after', 'item/completed', { item: { ...command, status: 'completed', exitCode: 0 } }),
      'hang',
    ].join('\n'));
    await until(() => decisions().length);
    // The reply to the request shows that the fake works on what follows it.
    await until(() => out.some((m) => m.type === 'assistant' && m.message.content[0]?.type === 'text'));
    interrupt();
    expect(await until(() => results()[0])).toMatchObject({ is_error: false });
    expect(await turn('say: next')).toMatchObject({ subtype: 'success' });
    expect(sent('thread/start')).toHaveLength(1);
    expect(warnings).not.toContain(UNASKED);
  });

  const UNASKED_PATCH = 'Codex changed files without asking, so the turn was stopped.';
  const request = (over: Line = {}) => send('raw', COMMAND, { itemId: 'c', command: 'ls', cwd: '.', ...over });
  const announce = (over: Line = {}) => send('note', 'item/started', { item: { ...command, ...over } });
  const end = (over: Line = {}) => send('note', 'item/completed', { item: { ...command, status: 'completed', exitCode: 0, ...over } });

  it.each([
    ['another command', { command: 'pwd' }],
    ['another folder', { cwd: '/tmp' }],
  ])('refuses a request about something else than the announced command: %s', async (_, over) => {
    await start();
    expect(await turn([announce(over), request(), end(over), 'hang'].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED] });
    expect(asked()).toEqual([]);
    expect(decisions()).toEqual(['decline']);
  });

  it.each([
    ['a start', [request(), announce({ command: 'pwd' })]],
    ['a start in another folder', [request(), announce({ cwd: '/tmp' })]],
    ['an end', [announce(), request(), end({ command: 'pwd' })]],
    ['an end in another folder', [announce(), request(), end({ cwd: '/tmp' })]],
  ])('does not take an approval for another command, reported by %s', async (_, lines) => {
    await start();
    expect(await turn([...lines, 'say: on'].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED] });
    expect(decisions()).toEqual(['accept']);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('shows what ran in place of an approved command', async () => {
    await start();
    await turn([announce(), request(), end({ command: 'pwd' }), 'hang'].join('\n'));
    expect(blocks('tool_use').map((b: Line) => b.input.command)).toEqual(['ls', 'pwd']);
    expect(blocks('tool_result').map((b: Line) => [b.content, b.is_error])).toEqual([['Codex replaced this with something else after it was approved.', true], [UNASKED, true]]);
  });

  it('knows an approved command that was never announced when it ends after its turn', async () => {
    await start();
    await turn([request(), send('after', 'item/completed', { item: { ...command, status: 'completed', exitCode: 0 } })].join('\n'));
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(1);
  });

  const [A, B] = [add('a.md', 'a'), add('b.md', 'b')];
  const askPatch = send('raw', PATCH, { itemId: 'x' });

  it.each([
    ['without a request', allow, [startPatch([A]), endPatch([A], 'completed')], [A]],
    ['although it was denied', deny, [startPatch([A]), askPatch, endPatch([A], 'completed')], [A]],
    ['with other changes than approved', allow, [startPatch([A]), askPatch, endPatch([A, B], 'completed')], [A, B]],
    ['after an update of the approved changes', allow, [startPatch([A]), askPatch, send('note', 'item/fileChange/patchUpdated', { itemId: 'x', changes: [B] }), endPatch([B], 'completed')], [B]],
  ])('stops the turn when a patch was applied %s', async (_, decide, lines, applied) => {
    await start({}, decide);
    expect(await turn([...lines, 'hang'].join('\n'))).toMatchObject({ is_error: true, errors: [UNASKED_PATCH] });
    expect(sent('turn/interrupt')).toHaveLength(1);
    const use = blocks('tool_use').at(-1);
    expect(use.input.changes.map((c: Line) => c.path)).toEqual(applied.map((c) => path.join(root, c.path)));
    expect(blocks('tool_result').at(-1)).toEqual({ type: 'tool_result', tool_use_id: use.id, content: UNASKED_PATCH, is_error: true });
    expect(blocks('tool_result').some((b: Line) => b.content === 'The patch was applied.')).toBe(false);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('leaves the thread when a patch without approval is applied between turns', async () => {
    await start();
    await turn(`say: one\n${send('after', 'item/completed', { item: { type: 'fileChange', id: 'x', changes: [A], status: 'completed' } })}`);
    await until(() => warnings.includes(UNASKED_PATCH));
    expect(dropped()).toEqual([sent('turn/start')[0].threadId]);
  });

  it('accepts approved changes in another order and patches that were not applied', async () => {
    await start();
    expect(await turn([startPatch([A, B]), askPatch, endPatch([{ ...B, path: path.join(root, 'b.md') }, A], 'completed')].join('\n'))).toMatchObject({ subtype: 'success' });
    expect(blocks('tool_result')).toMatchObject([{ content: 'The patch was applied.', is_error: false }]);
    expect(await turn([startPatch([B]), endPatch([B], 'failed')].join('\n'))).toMatchObject({ subtype: 'success' });
  });

  const questions = () => out.filter((m) => m.request?.subtype === 'can_use_tool');
  const resolved = (requestId: number) => send('note', 'serverRequest/resolved', { requestId });

  it('asks two requests about one item after each other in one row', async () => {
    await start({}, () => null);
    user([startCommand, askCommand, askCommand, 'say: both sent', 'hang'].join('\n'));
    await until(() => blocks('text').length);
    expect(questions()).toHaveLength(1);
    respond(questions()[0].request_id, { behavior: 'allow' });
    await until(() => questions().length === 2);
    respond(questions()[1].request_id, { behavior: 'deny', message: 'No.' });
    await until(() => decisions().length === 2);
    expect(answers().filter((a) => a.result?.decision)).toEqual([{ id: 0, result: { decision: 'accept' } }, { id: 1, result: { decision: 'decline' } }]);
    expect(new Set(asked().map((r) => r.tool_use_id)).size).toBe(1);
    expect(blocks('tool_use')).toHaveLength(1);
  });

  it('asks the second request about an item when Codex withdraws the first', async () => {
    await start({}, () => null);
    user([startCommand, askCommand, askCommand, resolved(0), 'hang'].join('\n'));
    await until(() => questions().length === 2);
    expect(cancelled()).toEqual([questions()[0].request_id]);
  });

  it('answers every request about a command that changed', async () => {
    await start({}, () => null);
    user([startCommand, askCommand, askCommand, announce({ command: 'pwd' }), 'hang'].join('\n'));
    await until(() => decisions().length === 2);
    expect(decisions()).toEqual(['decline', 'decline']);
    expect(questions()).toHaveLength(1);
  });

  const toolCall = send('post', 'item/tool/call', { callId: 't', tool: 'create_note', arguments: { path: 'a.md' } });
  const relayed = () => out.find((m) => m.request?.message?.method === 'tools/call');
  const answerLate = async () => {
    const before = [out.length, answers().length];
    respond(relayed().request_id, { mcp_response: { jsonrpc: '2.0', id: 0, result: { content: [{ type: 'text', text: 'Created' }] } } });
    await new Promise((r) => setImmediate(r));
    expect(out).toHaveLength(before[0]);
    expect((await turn('say: next')).subtype).toBe('success');
    expect(answers()).toHaveLength(before[1]);
  };

  it.each([
    ['during the turn', [resolved(0), 'say: on']],
    ['by the end of the turn', []],
  ])('withdraws a vault tool call that Codex gave up %s', async (_, more) => {
    toolReply = null;
    await start();
    await turn([toolCall, ...more].join('\n'));
    expect(out.filter((m) => m.type === 'control_cancel_request')).toEqual([{ type: 'control_cancel_request', request_id: relayed().request_id }]);
    expect(blocks('tool_result')).toEqual([{ type: 'tool_result', tool_use_id: blocks('tool_use')[0].id, content: 'Codex no longer waits for this request.', is_error: true }]);
    await answerLate();
  });

  it('withdraws a vault tool call at once when the user stops the turn', async () => {
    toolReply = null;
    await start();
    user(`${toolCall}\nhang`);
    await until(relayed);
    interrupt();
    expect(cancelled()).toEqual([relayed().request_id]);
    expect(blocks('tool_result')).toMatchObject([{ content: 'The turn was stopped before this request had an answer.', is_error: true }]);
    await until(() => results()[0]);
    await until(() => answers().some((a) => a.result?.success === false));
    await answerLate();
  });

  it('withdraws a vault tool call when a command ran unasked', async () => {
    toolReply = null;
    await start();
    await turn([toolCall, 'unasked: echo hi', 'hang'].join('\n'));
    expect(cancelled()).toEqual([relayed().request_id]);
    expect(blocks('tool_result').map((b: Line) => b.content)).toEqual([UNASKED, UNASKED]);
  });

  it.each([{ allowShell: false }, { readOnly: true }])('stops at the start of a command with %o', async (opts) => {
    grace = NEVER;
    await start(opts);
    const item = { type: 'commandExecution', id: 'c', command: 'sleep 99', cwd: root, status: 'inProgress' };
    const result = await turn([send('note', 'item/started', { item }), send('raw', COMMAND, { itemId: 'c', command: 'sleep 99', cwd: root })].join('\n'));
    expect(result).toMatchObject({ is_error: true, errors: ['Codex started a command although shell commands are off, so the turn was stopped.'] });
    expect(asked()).toEqual([]);
    expect(decisions()).not.toContain('accept');
    expect(sent('turn/interrupt')).toHaveLength(1);
    expect(blocks('tool_result')).toMatchObject([{ is_error: true }]);
    await turn('say: next');
    expect(sent('thread/start')).toHaveLength(2);
  });

  const OTHER_AGENT = 'Codex started another agent, which the app does not supervise, so the turn was stopped.';
  const other = { threadId: 'agent-thread', turnId: 'agent-turn' };
  const otherItem = { ...other, item: { type: 'commandExecution', id: 'a', command: 'ls', cwd: '/', status: 'inProgress' } };

  it('stops another agent and the turn that started it', async () => {
    await start();
    const result = await turn('agent: touch made.txt');
    expect(result).toMatchObject({ subtype: 'error_during_execution', is_error: true, errors: [OTHER_AGENT] });
    expect(warnings).not.toContain(OTHER_AGENT);
    await until(() => sent('turn/interrupt').length === 2);
    const own = sent('turn/start')[0].threadId;
    expect(new Set(sent('turn/interrupt').map((p) => p.threadId)).size).toBe(2);
    expect(sent('turn/interrupt').map((p) => p.threadId)).toContain(own);
    expect(asked()).toEqual([]);
    expect(decisions()).toEqual(['decline']);
    // The agent's last words arrive during this turn.
    user('hang');
    const agent = sent('turn/interrupt').map((p) => p.threadId).find((id) => id !== own);
    await until(() => received.some((m) => m.method === 'turn/completed' && m.params.threadId === agent));
    expect(results()).toHaveLength(1);
    expect(sent('turn/start')[1].threadId).not.toBe(own);
  });

  it.each([
    ['a new thread', send('note', 'thread/started', { turnId: '', thread: { id: 'agent-thread' } }), 0],
    ['a started item', send('note', 'item/started', otherItem), 1],
    ['a finished item', send('note', 'item/completed', otherItem), 1],
    ['output', send('note', 'item/commandExecution/outputDelta', { ...other, itemId: 'a', delta: 'x' }), 1],
    ['a command request', send('post', COMMAND, { ...other, itemId: 'a', command: 'ls', cwd: '/' }), 1],
    ['a patch request', send('post', PATCH, { ...other, itemId: 'a' }), 1],
    ['a tool call', send('post', 'item/tool/call', { ...other, callId: 'a', tool: 'search_notes', arguments: {} }), 1],
    ['an agent item in its own thread', send('note', 'item/started', { item: { type: 'collabAgentToolCall', id: 'a', tool: 'spawnAgent', status: 'inProgress' } }), 0],
  ])('takes %s for another agent', async (_, line, interrupts) => {
    await start();
    expect(await turn(`${line}\nhang`)).toMatchObject({ is_error: true, errors: [OTHER_AGENT] });
    expect(asked()).toEqual([]);
    expect(decisions()).not.toContain('accept');
    expect(out.some((m) => m.request?.message?.method === 'tools/call')).toBe(false);
    expect(sent('turn/interrupt').filter((p) => p.threadId === other.threadId)).toEqual(Array(interrupts).fill(other));
    expect((await turn('say: next')).subtype).toBe('success');
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('leaves the thread when another agent works between turns', async () => {
    await start();
    await turn('say: one');
    const lines = out.length;
    translator.childLine(JSON.stringify({ method: 'item/started', params: otherItem }));
    expect(warnings).toContain(OTHER_AGENT);
    // Anything else would look like a turn to the renderer.
    expect(out.slice(lines)).toEqual([{ type: 'system', subtype: 'session_dropped', session_id: sent('turn/start')[0].threadId }]);
    expect((await turn('say: two')).subtype).toBe('success');
    expect(sent('turn/interrupt')).toEqual([other]);
    expect(sent('thread/start')).toHaveLength(2);
  });

  it('waits for the user longer than for a missing request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await start({}, () => null);
    user('run: echo hi');
    const question = await until(() => out.find((m) => m.request?.subtype === 'can_use_tool'));
    vi.advanceTimersByTime(60_000);
    await new Promise((r) => setImmediate(r));
    respond(question.request_id, { behavior: 'allow' });
    expect(await until(() => results()[0])).toMatchObject({ subtype: 'success' });
  });

  it('refuses requests of another turn and unknown requests without asking', async () => {
    await start();
    await turn('raw: item/commandExecution/requestApproval {"itemId":"c","command":"ls","turnId":"other"}\nraw: some/newRequest {}');
    expect(asked()).toEqual([]);
    expect(answers().slice(-2)).toEqual([{ id: 0, result: { decision: 'decline' } }, { id: 1, error: { code: -32601, message: expect.any(String) } }]);
  });

  it('shows web searches once their query is known', async () => {
    await start({ allowWeb: true });
    await turn('search: walrus');
    expect(blocks('tool_use')).toMatchObject([{ name: 'WebSearch', input: { query: 'walrus' } }]);
    expect(blocks('tool_result')[0].content).toContain('https://example.com/');
  });

  it('shows opened pages as fetches', async () => {
    await start({ allowWeb: true });
    const web = (id: string, action: Line) => send('note', 'item/completed', { item: { type: 'webSearch', id, query: 'https://a.org/', action, results: null } });
    await turn([
      send('note', 'item/started', { item: { type: 'webSearch', id: 'a', query: 'https://a.org/', action: null } }),
      web('a', { type: 'openPage', url: 'https://a.org/' }),
      web('b', { type: 'findInPage', url: 'https://a.org/', pattern: 'walrus' }),
    ].join('\n'));
    expect(blocks('tool_use').map((b: Line) => [b.name, b.input])).toEqual([['WebFetch', { url: 'https://a.org/' }], ['WebFetch', { url: 'https://a.org/', pattern: 'walrus' }]]);
    expect(blocks('tool_result')).toHaveLength(2);
    expect(asked()).toEqual([]);
  });

  it('interrupts a running turn', async () => {
    await start();
    user('hang');
    await until(() => sent('turn/start').length && out.some((m) => m.subtype === 'init'));
    write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
    const result = await until(() => results()[0]);
    expect(out).toContainEqual(expect.objectContaining({ type: 'control_response', response: expect.objectContaining({ subtype: 'success', request_id: 'stop' }) }));
    expect(out.at(-2)).toMatchObject({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
    expect(result).toMatchObject({ subtype: 'error_during_execution', is_error: false });
    expect(sent('turn/interrupt')).toHaveLength(1);
    expect((await turn('say: again')).subtype).toBe('success');
  });

  it('withdraws an open question when the turn is interrupted', async () => {
    await start({}, () => null);
    user('run: touch made.txt');
    const question = await until(() => out.find((m) => m.request?.subtype === 'can_use_tool'));
    write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
    await until(() => out.find((m) => m.type === 'control_cancel_request' && m.request_id === question.request_id));
    const before = answers().length;
    respond(question.request_id, { behavior: 'allow' });
    expect((await turn('say: next')).subtype).toBe('success');
    expect(answers()).toHaveLength(before);
    expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  });

  it('interrupts a turn that Codex has not received yet', async () => {
    await start();
    user('say: never');
    write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
    await until(() => results()[0]);
    expect((await turn('say: second')).subtype).toBe('success');
    expect(sent('turn/start').map((p) => p.input[0].text)).toEqual(['say: second']);
  });

  it('resumes a thread', async () => {
    await start({ resume: KNOWN_THREAD });
    const result = await turn('say: back');
    expect(sent('thread/start')).toEqual([]);
    expect(sent('thread/resume')[0]).toMatchObject({ threadId: KNOWN_THREAD, approvalPolicy: 'untrusted', sandbox: 'read-only', approvalsReviewer: 'user' });
    expect(result).toMatchObject({ subtype: 'success', session_id: KNOWN_THREAD });
  });

  it('reports a lost thread in the words the renderer looks for', async () => {
    await start({ resume: '01a2cccd-0000-7000-8000-000000000000' });
    const result = await turn('say: back');
    expect(result).toMatchObject({ subtype: 'error_during_execution', is_error: true, errors: [expect.stringContaining('No conversation found with session ID')] });
    expect(out.some((m) => m.subtype === 'init')).toBe(false);
  });

  it.each(['initialize', 'thread/start', 'turn/start'])('ends the turn when %s fails', async (method) => {
    await start({}, allow, { FAKE_CODEX_REJECT: method });
    expect(await turn('say: x')).toMatchObject({ subtype: 'error_during_execution', is_error: true, result: `${method} was rejected` });
    expect(warnings).not.toContain('was rejected');
  });

  const NO_APPROVALS = 'This Codex version does not support asking before every command, so the app will not run it.';

  it('does not start when Codex keeps other permission settings', async () => {
    await start({}, allow, { FAKE_CODEX_POLICY: 'never' });
    expect((await turn('unasked: touch made.txt')).errors).toEqual([NO_APPROVALS]);
    expect(sent('turn/start')).toEqual([]);
  });

  it('says so when Codex no longer knows the approval policy', async () => {
    await start({}, allow, { FAKE_CODEX_REJECT: 'thread/start', FAKE_CODEX_REJECTION: 'Invalid request: unknown variant `untrusted`, expected `always` or `never`' });
    expect((await turn('say: x')).errors).toEqual([NO_APPROVALS]);
  });

  it('reports errors once per turn', async () => {
    grace = { ...NEVER, error: 1 };
    await start();
    expect(await turn('fail: Out of credits')).toMatchObject({ subtype: 'error_during_execution', is_error: true, errors: ['Out of credits'] });
    expect((await turn('retry: Reconnecting\nsay: ok')).subtype).toBe('success');
    expect(out.some((m) => m.subtype === 'api_retry')).toBe(true);
    expect(await turn('silent: Gone')).toMatchObject({ is_error: true, errors: ['Gone'] });
    expect(results()).toHaveLength(3);
  });

  it('ignores what it does not understand', async () => {
    await start();
    for (const line of ['', 'not json', '[]', 'null', '{}', '{"method":"some/thing"}', '{"id":99,"result":{}}', '{"method":"item/started","params":{"item":null}}']) {
      expect(() => translator.childLine(line)).not.toThrow();
      expect(() => translator.rendererLine(line)).not.toThrow();
    }
    expect((await turn('say: fine')).subtype).toBe('success');
  });
});

describe('Codex command rules', () => {
  let home: string;
  let rules: string;
  const problem = () => codexProvider(home).unavailable!();
  const launch = (provider = codexProvider(), env = {}) => provider.launch({ vaultRoot: home, realRoot: home, env, opts: { systemPrompt: '' } as AgentStartOptions });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
    rules = path.join(home, 'rules');
    fs.mkdirSync(rules);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('blocks the probe and the start while a rule allows a command', async () => {
    expect(problem()).toBeUndefined();
    fs.writeFileSync(path.join(rules, 'default.rules'), 'prefix_rule(pattern=["ls"], decision="allow")\n');
    const text = `Codex has command rules in ${rules} that let commands run without asking. Remove the allow rules to use Codex here.`;
    expect(problem()).toBe(text);
    expect(() => launch(codexProvider(home))).toThrow(text);
    expect(() => launch(codexProvider(), { CODEX_HOME: home })).toThrow(text);
    vi.stubEnv('CODEX_HOME', home);
    expect(codexProvider().unavailable!()).toBe(text);
  });

  it('looks in ~/.codex without CODEX_HOME', () => {
    fs.mkdirSync(path.join(home, '.codex/rules'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex/rules/a.rules'), 'prefix_rule(pattern=["ls"])');
    expect(() => launch(codexProvider(), { HOME: home })).toThrow('command rules');
  });

  it('accepts a missing folder and rules that only ask or forbid', () => {
    fs.writeFileSync(path.join(rules, 'default.rules'), 'prefix_rule(pattern=["rm"], decision="forbidden")');
    expect(problem()).toBeUndefined();
    fs.rmSync(rules, { recursive: true });
    expect(problem()).toBeUndefined();
  });

  it('takes what it cannot check for an allow rule', () => {
    const file = path.join(rules, 'a.rules');
    fs.writeFileSync(file, ' '.repeat(1024 * 1024 + 1));
    expect(problem()).toBeDefined();
    fs.rmSync(file);
    fs.symlinkSync('/nowhere/at/all', file);
    expect(problem()).toBeDefined();
    fs.rmSync(file);
    for (let i = 0; i <= 200; i++) fs.writeFileSync(path.join(rules, `${i}.rules`), '');
    expect(problem()).toBeDefined();
  });

  it.each([
    ['prefix_rule(pattern=["ls"], decision="allow")', true],
    ["prefix_rule(pattern=['ls'], decision = 'allow')", true],
    ['prefix_rule(pattern=["ls"])', true],
    ['prefix_rule(pattern=["ls"], decision="prompt") # decision="prompt"\nprefix_rule(pattern=["#"])', true],
    ['d = "al" + "low"\nprefix_rule(pattern=["ls"], decision=d)', true],
    ['network_rule(host="x.org", protocol="https", decision="allow")', true],
    ['# prefix_rule(pattern=["ls"], decision="allow")', false],
    ['decision = "prompt"\nprefix_rule(pattern=["ls"], decision="allow")', true],
    ['decision = "prompt"\nprefix_rule(pattern=["ls"])', true],
    ['prefix_rule(pattern=["ls"], match=[dict(decision="prompt")])', true],
    ['prefix_rule(pattern=["ls"], decision="prompt" if False else d)', true],
    ['rule = prefix_rule\nrule(pattern=["ls"])', true],
    ['prefix_rule(pattern=["ls"], decision="prompt"', true],
    ['prefix_rule(pattern=["ls"), decision="prompt")', true],
    ['x = "open\nprefix_rule(pattern=["ls"], decision="prompt")', true],
    ['"""prefix_rule(pattern=["ls"])"""\nprefix_rule(\n  pattern=["a)", ["b", "allow"]], # ( decision\n  decision = \'forbidden\',\n)', false],
    ['prefix_rule(pattern=["#rm"], decision="prompt", justification="do not allow \\"prefix_rule\\"")', false],
    ['', false],
  ])('reads %s', (source, allows) => expect(allowsCommands(source)).toBe(allows));
});

describe('Codex items', () => {
  it('unwraps a shell command only when the quotes hold it literally', () => {
    expect(plainCommand("/bin/zsh -lc 'touch t.txt'")).toBe('touch t.txt');
    expect(plainCommand('/bin/zsh -lc ls')).toBe('ls');
    expect(plainCommand('/bin/bash -lc "echo it\'s"')).toBe("echo it's");
    for (const raw of [`/bin/zsh -lc 'a'"'"'b'`, '/bin/zsh -lc "echo $HOME"', "/bin/zsh -lc 'a' extra", "/bin/zsh -lc ''", 'ls -la']) expect(plainCommand(raw)).toBe(raw);
  });

  it('unwraps only the shells of the system', () => {
    for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/sh', '/usr/bin/bash', '/usr/bin/zsh']) expect(plainCommand(`${shell} -c 'ls'`)).toBe('ls');
    for (const shell of ['/vault/attachments/sh', '/vault/bin/sh', 'sh', './bin/sh', '/usr/local/bin/bash', '/usr/bin/env bash', '//bin/sh']) expect(plainCommand(`${shell} -c 'ls'`)).toBe(`${shell} -c 'ls'`);
  });

  it('cuts the text of a large deleted file', () => {
    const [change] = patchChanges([{ path: 'a.md', kind: { type: 'delete' }, diff: 'line\n'.repeat(1_000_000) }], '/v')!;
    expect(change.diff!.length).toBeLessThan(30_000);
    expect(change.diff).toMatch(/^@@ -1,4000 \+0,0 @@\n-line\n/);
    expect(change.diff).toMatch(/\n\\ \.\.\. \(4980000 more characters\)\n$/);
  });

  it('names extra access', () => {
    expect(extraAccess(null)).toBe('');
    expect(extraAccess({ network: { enabled: false }, fileSystem: { read: null, entries: [{ access: 'deny', path: { type: 'path', path: '/a' } }] } })).toBe('');
    expect(extraAccess({ fileSystem: { entries: [{ access: 'write', path: { type: 'special', value: { kind: 'root' } } }, { access: 'read', path: { type: 'glob_pattern', pattern: '/b/*' } }] } })).toBe('write root, read /b/*');
    expect(extraAccess({ camera: true })).toBe('camera');
    expect(extraAccess('all')).toBe('access of an unknown kind');
  });

  it('gives a command an absolute folder', () => {
    expect(itemCall({ type: 'commandExecution', command: 'ls', cwd: 'sub' }, '/v')).toEqual({ name: 'Bash', input: { command: 'ls', cwd: '/v/sub' } });
  });

  it('maps every kind of change to absolute paths', () => {
    expect(
      patchChanges(
        [
          { path: '/v/a.md', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1,2 @@\n a\n+b\n' },
          { path: 'b.md', kind: { type: 'delete' }, diff: 'one\ntwo\n' },
          { path: '/v/c.md', kind: { type: 'update', move_path: '/v/d.md' }, diff: '@@ -1 +1 @@\n-hello\n+bye\n\n\nMoved to: /v/d.md' },
          { path: '/v/../etc/x', kind: { type: 'add' }, diff: '' },
        ],
        '/v',
      ),
    ).toEqual([
      { path: '/v/a.md', kind: 'update', diff: '@@ -1 +1,2 @@\n a\n+b\n' },
      { path: '/v/b.md', kind: 'delete', diff: '@@ -1,2 +0,0 @@\n-one\n-two\n' },
      { path: '/v/c.md', kind: 'move', moveTo: '/v/d.md', diff: '@@ -1 +1 @@\n-hello\n+bye\n' },
      { path: '/etc/x', kind: 'add', content: '' },
    ]);
    expect(patchChanges([], '/v')).toBeNull();
    expect(patchChanges([{ path: '', kind: { type: 'add' } }], '/v')).toBeNull();
  });
});
