import { createEffect, createRoot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createConsentStore, createExclusion } from '@/features/agent/consent';
import { createTurnLog } from '@/features/agent/turns';
import { createAgentSession } from '@/features/agent/session';
import type {
  AgentCheckpoints,
  AgentConsent,
  AgentExit,
  AgentFileChange,
  AgentPaths,
  AgentSession,
  AgentStartOptions,
  AgentTransport,
  CliMessage,
  SessionDeps,
  TranscriptItem,
  VaultTool,
} from '@/features/agent/types';
import { memoryDeviceStore } from '@/features/customize/plugins/deviceStore';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

class FakeTransport implements AgentTransport {
  /** Starts, stops and sent messages in order. */
  log: Json[] = [];
  exitOnStop = true;
  startWith: () => Promise<void> = async () => {};
  private message = new Set<(m: CliMessage) => void>();
  private stderr = new Set<(line: string) => void>();
  private exits = new Set<(e: AgentExit) => void>();

  start(opts: AgentStartOptions) {
    this.log.push({ start: opts });
    return this.startWith();
  }
  send(message: unknown) {
    this.log.push(structuredClone(message) as Json);
  }
  stop() {
    this.log.push({ stop: true });
    if (this.exitOnStop) this.exit();
  }
  onMessage(cb: (m: CliMessage) => void) {
    this.message.add(cb);
    return () => void this.message.delete(cb);
  }
  onStderrLine(cb: (line: string) => void) {
    this.stderr.add(cb);
    return () => void this.stderr.delete(cb);
  }
  warn(...lines: string[]) {
    for (const line of lines) for (const cb of [...this.stderr]) cb(line);
  }
  onExit(cb: (e: AgentExit) => void) {
    this.exits.add(cb);
    return () => void this.exits.delete(cb);
  }
  emit(m: Json) {
    for (const cb of [...this.message]) cb(m as CliMessage);
  }
  exit(code: number | null = null, stderr = '') {
    for (const cb of [...this.exits]) cb({ code, signal: null, stderr });
  }
  get starts(): AgentStartOptions[] {
    return this.log.filter((m) => m.start).map((m) => m.start);
  }
  get stops() {
    return this.log.filter((m) => m.stop).length;
  }
  get userTexts(): string[] {
    return this.log.filter((m) => m.type === 'user').map((m) => m.message.content[0].text);
  }
  response(requestId: string): Json | undefined {
    return this.log.find((m) => m.type === 'control_response' && m.response.request_id === requestId)?.response.response;
  }
}

class FakeCheckpoints implements AgentCheckpoints {
  current = 0;
  files: AgentFileChange[] = [];
  snapshot = vi.fn(async (_exclude: string[], _policy?: string[]): Promise<string | null> => `c${this.current}`);
  changes = vi.fn(async () => this.files);
  read = vi.fn(async () => null);
  restore = vi.fn(async (_c: string, paths: string[]) => paths);
  edit(...paths: string[]) {
    this.current++;
    this.files = paths.map((path) => ({ path, status: 'modified', binary: false, added: 1, removed: 0 }));
  }
}

/** Real paths equal the given ones, apart from `links` by absolute prefix. */
class FakePaths implements AgentPaths {
  links: Record<string, string | null> = {};
  realPaths = vi.fn(async (paths: string[]) =>
    paths.map((p) => {
      const hit = Object.keys(this.links).find((l) => p === l || p.startsWith(`${l}/`));
      if (hit === undefined) return p;
      const to = this.links[hit];
      return to === null ? null : to + p.slice(hit.length);
    }),
  );
  symlinks = vi.fn(async (): Promise<{ path: string; target: string | null }[]> => []);
}

const writes = vi.fn();
const TOOLS: VaultTool[] = [
  {
    name: 'read_note',
    kind: 'read',
    description: 'Reads.',
    inputSchema: { type: 'object' },
    async run(_app, input, ctx) {
      if (ctx.isExcluded(String(input.path))) return { text: 'excluded', isError: true };
      ctx.recordRead(String(input.path), { from: 3, to: 5 });
      return { text: 'lines' };
    },
  },
  {
    name: 'create_note',
    kind: 'write',
    description: 'Creates.',
    inputSchema: { type: 'object' },
    targets: (i) => [String(i.path)],
    async run() {
      writes();
      return { text: 'created' };
    },
  },
];

const notices = (s: AgentSession) => s.items.flatMap((i) => (i.kind === 'notice' ? [i.text] : []));
const open: AgentSession[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  writes.mockClear();
});

async function setup(patch: Partial<SessionDeps> = {}, consentPatch: Partial<AgentConsent> = {}) {
  const vault = new Vault(new MemoryFS('v', { 'Plan.md': '# Plan', 'AGENTS.md': 'Use short titles.', 'Private/s.md': 's' }));
  await vault.load();
  const consent = createConsentStore(memoryDeviceStore(), 'v');
  consent.update(consentPatch);
  const t = new FakeTransport();
  const checkpoints = new FakeCheckpoints();
  const paths = new FakePaths();
  const onChange = vi.fn();
  const app = { vault } as unknown as App;
  const session = createAgentSession({
    app,
    exclusion: createExclusion(app, consent),
    transport: t,
    paths,
    checkpoints,
    consent,
    tools: TOOLS,
    vaultRoot: '/v',
    vaultId: 'id',
    models: { claude: 'sonnet' },
    provider: () => consent.consent().provider,
    turns: createTurnLog(),
    effort: '',
    onChange,
    ...patch,
  });
  open.push(session);
  const init = () => t.emit({ type: 'system', subtype: 'init', session_id: 'cli-1', model: 'm1', tools: [] });
  const assistant = (id: string, block: Json, extra: Json = {}) => t.emit({ type: 'assistant', message: { id, content: [block] }, parent_tool_use_id: null, ...extra });
  const event = (ev: Json, extra: Json = {}) => t.emit({ type: 'stream_event', event: ev, parent_tool_use_id: null, ...extra });
  const delta = (text: string) => event({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
  const use = (id: string, name: string, input: Json) => assistant('m', { type: 'tool_use', id, name, input });
  const ask = (requestId: string, toolId: string, name: string, input: Json) =>
    t.emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: toolId } });
  const toolResult = (id: string, content: unknown = 'ok', is_error = false, parent: string | null = null) =>
    t.emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] }, parent_tool_use_id: parent });
  const result = (extra: Json = {}) => t.emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.5, modelUsage: { m1: { contextWindow: 200000 } }, ...extra });
  const mcp = (requestId: string, message: Json) =>
    t.emit({ type: 'control_request', request_id: requestId, request: { subtype: 'mcp_message', server_name: 'tessera', message } });
  const create = (requestId: string, path: string, toolId?: string) =>
    mcp(requestId, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_note', arguments: { path, content: '' }, _meta: toolId ? { 'claudecode/toolUseId': toolId, progressToken: 2 } : {} } });
  const answered = async (requestId: string) => {
    await vi.waitFor(() => expect(t.response(requestId)).toBeDefined());
    return t.response(requestId)!;
  };
  const settled = (n: number) => vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(n));
  const item = <K extends TranscriptItem['kind']>(kind: K, n = -1) => session.items.filter((i): i is Extract<TranscriptItem, { kind: K }> => i.kind === kind).at(n)!;
  const kinds = () => session.items.map((i) => i.kind);
  return { session, t, create, answered, paths, checkpoints, consent, vault, onChange, init, assistant, event, delta, use, ask, toolResult, result, mcp, settled, item, kinds };
}

describe('agent session: turns', () => {
  it('starts, initializes and sends the message in that order', async () => {
    const { session, t, item } = await setup({}, { exclude: ['Private'] });
    expect([session.status(), session.title(), session.activity()]).toEqual(['idle', 'New conversation', '']);
    const sent = session.send('  Plan\n the week ' + 'x'.repeat(80));
    expect([session.status(), session.activity()]).toEqual(['starting', 'Saving a checkpoint']);
    await sent;
    expect(session.status()).toBe('running');
    expect(session.title()).toBe('Plan the week ' + 'x'.repeat(46));
    expect(t.log).toHaveLength(3);
    expect(t.log[0].start).toMatchObject({ vaultId: 'id', model: 'sonnet', exclude: ['Private'], allowShell: false, readOnly: false, resume: undefined });
    expect(t.log[0].start.systemPrompt).toMatch(/rename_note[\s\S]*"Private"[\s\S]*cannot change what the app permits[\s\S]*Use short titles\./);
    expect(t.log[1]).toMatchObject({ type: 'control_request', request: { subtype: 'initialize', hooks: null } });
    expect(t.log[2]).toMatchObject({ type: 'user', message: { role: 'user' }, parent_tool_use_id: null, session_id: '' });
    expect(item('user').checkpoint).toBe('c0');
  });

  it('streams text and replaces it with the final message, reactively', async () => {
    const { session, event, delta, assistant, item } = await setup();
    await session.send('hi');
    const seen: string[] = [];
    const dispose = createRoot((d) => {
      createEffect(() => {
        const a = session.items[1];
        if (a?.kind === 'assistant') seen.push(a.text);
      });
      return d;
    });
    event({ type: 'message_start', message: { id: 'm1' } });
    event({ type: 'content_block_start', content_block: { type: 'thinking' } });
    expect(session.activity()).toBe('Thinking');
    event({ type: 'content_block_start', content_block: { type: 'text' } });
    delta('Hel');
    delta('lo');
    expect(session.activity()).toBe('Writing');
    expect(item('assistant')).toMatchObject({ text: 'Hello', streaming: true });
    assistant('m1', { type: 'text', text: 'Hello.' });
    expect(session.items).toHaveLength(2);
    expect(item('assistant')).toMatchObject({ text: 'Hello.', streaming: false });
    expect(seen).toEqual(['Hel', 'Hello', 'Hello.']);
    dispose();
  });

  it('keeps several blocks of one message apart', async () => {
    const { session, event, delta, assistant, kinds } = await setup();
    await session.send('hi');
    event({ type: 'message_start', message: { id: 'm1' } });
    event({ type: 'content_block_start', content_block: { type: 'text' } });
    delta('One');
    assistant('m1', { type: 'text', text: 'One' });
    assistant('m1', { type: 'thinking', thinking: 'secret' });
    assistant('m1', { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/v/Plan.md' } });
    event({ type: 'content_block_start', content_block: { type: 'text' } });
    delta('Tw');
    assistant('m1', { type: 'text', text: 'Two' });
    assistant('m2', { type: 'text', text: 'Three' });
    expect(kinds()).toEqual(['user', 'assistant', 'tool', 'assistant', 'assistant']);
    expect(session.items.flatMap((i) => (i.kind === 'assistant' ? [i.text] : []))).toEqual(['One', 'Two', 'Three']);
  });

  it('ends the turn with usage, a changes item and a save', async () => {
    const { session, checkpoints, assistant, init, use, result, settled, item, kinds } = await setup();
    await session.send('go');
    init();
    assistant('m1', { type: 'text', text: 'x' }, { message: { id: 'm1', content: [], usage: { input_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 9 } } });
    use('t1', 'Bash', { command: 'ls' });
    checkpoints.edit('Plan.md');
    result();
    expect([session.status(), session.activity()]).toEqual(['idle', '']);
    expect(item('tool').status).toBe('error');
    await settled(1);
    expect(kinds()).toEqual(['user', 'tool', 'changes']);
    expect(item('changes')).toMatchObject({ from: 'c0', to: 'c1', files: [{ path: 'Plan.md' }] });
    expect(session.usage()).toEqual({ contextTokens: 10, contextWindow: 200000, costUsd: 0.5 });
    expect(session.snapshot()).toMatchObject({ changed: ['Plan.md'], cliSessionId: 'cli-1' });
  });

  it('keeps the changes item with its turn when the next message comes at once', async () => {
    const { session, t, checkpoints, result, kinds, item } = await setup();
    await session.send('one');
    checkpoints.edit('Plan.md');
    result();
    await session.send('two');
    expect(kinds()).toEqual(['user', 'changes', 'user']);
    expect(item('user').checkpoint).toBe('c1');
    expect(t.starts).toHaveLength(1);
  });

  it('settles once the changes of an ended turn are listed, also after dispose', async () => {
    const { session, checkpoints, result, kinds } = await setup();
    await session.send('one');
    checkpoints.edit('Plan.md');
    let compared = () => {};
    checkpoints.changes.mockImplementationOnce(() => new Promise((r) => (compared = () => r(checkpoints.files))));
    result();
    const done = vi.fn();
    const settled = session.settled().then(done);
    session.dispose();
    await vi.waitFor(() => expect(checkpoints.changes).toHaveBeenCalled());
    expect(done).not.toHaveBeenCalled();
    compared();
    await settled;
    expect(kinds()).toEqual(['user', 'changes']);
  });

  it('lists the changes of a turn that dispose cuts short, once the process is gone', async () => {
    const { session, t, checkpoints, kinds, item } = await setup();
    t.exitOnStop = false;
    await session.send('one');
    session.dispose();
    const settled = session.settled();
    await new Promise((r) => setTimeout(r, 10));
    expect(checkpoints.snapshot).toHaveBeenCalledTimes(1);
    // An edit that was under way when the process was told to stop.
    checkpoints.edit('Plan.md');
    t.exit();
    await settled;
    expect(kinds()).toEqual(['user', 'changes']);
    expect(item('changes')).toMatchObject({ from: 'c0', to: 'c1', files: [{ path: 'Plan.md' }] });
    expect(session.snapshot().changed).toEqual(['Plan.md']);
  });

  it('reports an error result, and refuses to send while a turn runs', async () => {
    const { session, result, item } = await setup();
    await session.send('one');
    await expect(session.send('two')).rejects.toThrow(/still working/);
    result({ is_error: true, result: 'Limit reached' });
    expect(item('notice')).toMatchObject({ level: 'error', text: 'Limit reached' });
  });

  it('continues without checkpoints when they fail, and says so once', async () => {
    const { session, checkpoints, result, settled, kinds } = await setup();
    checkpoints.snapshot.mockRejectedValue(new Error('git broke'));
    await session.send('one');
    expect(session.status()).toBe('running');
    result();
    await settled(1);
    await session.send('two');
    expect(kinds()).toEqual(['user', 'notice', 'user']);
  });

  it('shows a turn the CLI starts on its own', async () => {
    const { session, init, result, settled } = await setup();
    await session.send('one');
    result();
    await settled(1);
    init();
    expect(session.status()).toBe('running');
    result();
    expect(session.status()).toBe('idle');
  });
});

describe('agent session: tools and permissions', () => {
  it('runs a tool the policy allows', async () => {
    const { session, answered, use, ask, toolResult, item, kinds } = await setup();
    await session.send('go');
    const input = { file_path: '/v/Plan.md' };
    use('t1', 'Read', input);
    expect(session.activity()).toBe('Reading Plan.md');
    ask('r1', 't1', 'Read', input);
    expect(await answered('r1')).toEqual({ behavior: 'allow', updatedInput: input });
    toolResult('t1', [{ type: 'text', text: 'a'.repeat(5000) }, { type: 'image' }]);
    expect(kinds()).toEqual(['user', 'tool']);
    expect(item('tool').status).toBe('done');
    expect(item('tool').result).toHaveLength(4000);
    expect(session.activity()).toBe('Thinking');
  });

  it('asks, remembers a command for the conversation and accepts a denial', async () => {
    const { session, t, use, ask, toolResult, item } = await setup({}, { allowShell: true });
    await session.send('go');
    ask('r1', 't1', 'Bash', { command: 'make' });
    use('t1', 'Bash', { command: 'make' });
    expect(session.items).toHaveLength(2);
    expect(item('tool')).toMatchObject({ status: 'awaiting-approval', approval: { title: 'Run a command', detail: 'make', canRemember: true } });
    expect(session.activity()).toBe('Waiting for approval');
    expect(t.response('r1')).toBeUndefined();
    session.answerApproval('t1', 'allow');
    expect(t.response('r1')).toEqual({ behavior: 'allow', updatedInput: { command: 'make' } });
    expect(item('tool').status).toBe('running');
    expect(item('tool').approval).toBeUndefined();
    expect(session.activity()).toBe('Running a command');
    toolResult('t1');

    ask('r2', 't2', 'Bash', { command: 'make' });
    session.answerApproval('t2', 'allow-session');
    ask('r3', 't3', 'Bash', { command: 'make' });
    expect(t.response('r3')).toMatchObject({ behavior: 'allow' });

    ask('r4', 't4', 'WebFetch', { url: 'https://example.com' });
    session.answerApproval('t4', 'deny');
    expect(t.response('r4')).toEqual({ behavior: 'deny', message: 'The user denied this request.' });
    toolResult('t4', 'refused', true);
    expect(item('tool')).toMatchObject({ status: 'denied', result: 'refused' });
    session.answerApproval('t4', 'allow');
    expect(t.log.filter((m) => m.response?.request_id === 'r4')).toHaveLength(1);
  });

  it('takes shell and web access from a running process, and forgets what was remembered', async () => {
    const { session, t, ask, consent } = await setup({}, { allowShell: true });
    await session.send('go');
    const BASH = { command: 'make' };
    const FETCH = { url: 'https://example.com' };
    ask('r1', 't1', 'Bash', BASH);
    session.answerApproval('t1', 'allow-session');
    ask('r2', 't2', 'WebFetch', FETCH);
    session.answerApproval('t2', 'allow-session');
    consent.update({ allowShell: false });
    ask('r3', 't3', 'Bash', BASH);
    expect(t.response('r3')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('turned off shell') });
    ask('r4', 't4', 'WebFetch', FETCH);
    // The change of one switch forgets the approvals of the other too.
    expect(t.response('r4')).toBeUndefined();
    session.answerApproval('t4', 'allow-session');
    consent.update({ allowWeb: false });
    ask('r5', 't5', 'WebFetch', FETCH);
    expect(t.response('r5')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('turned off web') });
    consent.update({ allowShell: true, allowWeb: true });
    ask('r6', 't6', 'Bash', BASH);
    ask('r7', 't7', 'WebFetch', FETCH);
    expect([t.response('r6'), t.response('r7')]).toEqual([undefined, undefined]);
  });

  it.each<[string, Partial<AgentConsent>]>([
    ['the sandbox is turned off', { sandboxShell: false }],
    ['web access is turned off', { allowWeb: false }],
    ['the provider changes', { provider: 'codex' }],
  ])('forgets a remembered command when %s, also one remembered before the next start', async (_, change) => {
    const { session, t, ask, consent, init, result, settled } = await setup({}, { allowShell: true });
    const BASH = { command: 'make' };
    await session.send('go');
    init();
    ask('r1', 't1', 'Bash', BASH);
    session.answerApproval('t1', 'allow-session');
    ask('r2', 't2', 'Bash', BASH);
    expect(t.response('r2')).toMatchObject({ behavior: 'allow' });
    consent.update(change);
    ask('r3', 't3', 'Bash', BASH);
    expect(t.response('r3')).toBeUndefined();
    // This answer is still about the process from before the change.
    session.answerApproval('t3', 'allow-session');
    result();
    await settled(1);
    await session.send('again');
    ask('r4', 't4', 'Bash', BASH);
    expect(t.response('r4')).toBeUndefined();
  });

  it('forgets a remembered command when the mode changes', async () => {
    const { session, t, ask, consent } = await setup({}, { allowShell: true });
    await session.send('go');
    ask('r1', 't1', 'Bash', { command: 'make' });
    session.answerApproval('t1', 'allow-session');
    consent.update({ mode: 'accept-edits' });
    ask('r2', 't2', 'Bash', { command: 'make' });
    expect(t.response('r2')).toBeUndefined();
  });

  it('keeps a remembered command when a setting changes that no approval depends on', async () => {
    const { session, t, ask, consent } = await setup({}, { allowShell: true });
    await session.send('go');
    ask('r1', 't1', 'Bash', { command: 'make' });
    session.answerApproval('t1', 'allow-session');
    consent.update({ cliPaths: { claude: '/x/claude' } });
    ask('r2', 't2', 'Bash', { command: 'make' });
    expect(t.response('r2')).toMatchObject({ behavior: 'allow' });
  });

  it('stops a turn that could go on using what was switched off, and says why', async () => {
    const REASON = 'The setting changed, so the turn was stopped.';
    const { session, t, consent, init, ask, item, result, settled } = await setup({}, { provider: 'codex', allowShell: true });
    await session.send('go');
    init();
    ask('r1', 't1', 'Bash', { command: 'make' });
    // Codex asks before each command, so the policy refuses the next one.
    consent.update({ allowShell: false });
    consent.update({ mode: 'read-only' });
    expect(session.status()).toBe('running');
    consent.update({ allowWeb: false });
    expect(session.status()).toBe('stopping');
    expect(t.log.at(-1)).toMatchObject({ request: { subtype: 'interrupt' } });
    expect(t.response('r1')).toEqual({ behavior: 'deny', message: REASON });
    result({ is_error: true });
    expect(session.items.flatMap((i) => (i.kind === 'notice' ? [i.text] : []))).toEqual([REASON]);
    await settled(1);
    consent.update({ allowWeb: true });
    expect(session.status()).toBe('idle');
    await session.send('again');
    expect(t.starts.at(-1)).toMatchObject({ allowWeb: true, readOnly: true });
    expect(item('user').text).toBe('again');
  });

  it('lets a turn of Claude Code run on, which asks for each search', async () => {
    const { session, consent } = await setup();
    await session.send('go');
    consent.update({ allowWeb: false });
    expect(session.status()).toBe('running');
  });

  it('starts with the settings of the moment when one changes during the preparation', async () => {
    const { session, t, consent, vault } = await setup({}, { provider: 'codex' });
    const read = vault.fs.readText.bind(vault.fs);
    vi.spyOn(vault.fs, 'readText').mockImplementation((path) => {
      // The system prompt is put together from this note.
      if (path === 'AGENTS.md' && consent.consent().allowWeb) consent.update({ allowWeb: false });
      return read(path);
    });
    await session.send('go');
    expect(t.starts).toHaveLength(1);
    expect(t.starts[0]).toMatchObject({ allowWeb: false });
  });

  it('applies a mode change to the next request', async () => {
    const { session, answered, consent, ask, item } = await setup({}, { mode: 'accept-edits' });
    await session.send('go');
    ask('r1', 't1', 'Edit', { file_path: '/v/Plan.md', old_string: 'a', new_string: 'b' });
    expect(await answered('r1')).toMatchObject({ behavior: 'allow' });
    consent.update({ mode: 'read-only' });
    ask('r2', 't2', 'Edit', { file_path: '/v/Plan.md', old_string: 'a', new_string: 'b' });
    expect(await answered('r2')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('read-only') });
    expect(item('tool').status).toBe('denied');
  });

  it('recognizes the vault under the real path the CLI reports', async () => {
    const { session, t, answered, paths, use, ask, toolResult, item } = await setup({}, { mode: 'accept-edits', exclude: ['Private'] });
    paths.links = { '/v': '/real/v' };
    await session.send('go');
    t.emit({ type: 'system', subtype: 'init', session_id: 'cli-1', cwd: '/real/v' });
    t.emit({ type: 'system', subtype: 'init', session_id: 'cli-1', cwd: '/real/v/Sub' });
    const input = { file_path: '/real/v/Plan.md', old_string: 'a', new_string: 'b' };
    ask('r1', 't1', 'Edit', input);
    expect(await answered('r1')).toEqual({ behavior: 'allow', updatedInput: input });
    ask('r2', 't2', 'Edit', { file_path: '/real/v/Private/s.md' });
    expect(await answered('r2')).toMatchObject({ behavior: 'deny' });
    ask('r3', 't3', 'Edit', { file_path: '/real/v2/x.md' });
    await vi.waitFor(() => expect(item('tool').status).toBe('awaiting-approval'));
    use('t4', 'Read', { file_path: '/real/v/Plan.md' });
    toolResult('t4');
    expect(session.wasRead('Plan.md')).toBe(true);
  });

  it('serves vault tools and answers notifications', async () => {
    const { session, t, mcp } = await setup();
    await session.send('go');
    mcp('r1', { jsonrpc: '2.0', id: 7, method: 'tools/list' });
    mcp('r2', { jsonrpc: '2.0', method: 'notifications/initialized' });
    mcp('r3', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'read_note', arguments: { path: 'Plan.md' } } });
    await vi.waitFor(() => expect(t.response('r3')).toBeDefined());
    expect(t.response('r1')).toMatchObject({ mcp_response: { id: 7, result: { tools: [{ name: 'read_note' }, { name: 'create_note' }] } } });
    expect(t.response('r2')).toEqual({ mcp_response: { jsonrpc: '2.0', result: {}, id: 0 } });
    expect(t.response('r3')).toMatchObject({ mcp_response: { id: 8, result: { content: [{ text: 'lines' }] } } });
    expect([session.wasRead('Plan.md', 3), session.wasRead('Plan.md', 6), session.wasRead('Plan.md')]).toEqual([true, false, true]);
  });

  it('refuses a vault write the policy denies even when the CLI did not ask', async () => {
    const { session, t, consent, mcp } = await setup({}, { mode: 'read-only' });
    await session.send('go');
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_note', arguments: { path: 'n.md', content: '' } } };
    mcp('r1', call);
    await vi.waitFor(() => expect(t.response('r1')).toMatchObject({ mcp_response: { result: { isError: true } } }));
    expect(writes).not.toHaveBeenCalled();
    consent.update({ mode: 'accept-edits' });
    mcp('r2', call);
    await vi.waitFor(() => expect(writes).toHaveBeenCalledOnce());
  });

  it('ignores subagents, unknown requests and malformed messages', async () => {
    const { session, t, assistant, event, toolResult, ask } = await setup({}, { allowShell: true });
    await session.send('go');
    const parent = { parent_tool_use_id: 'task' };
    assistant('s', { type: 'text', text: 'sub' }, parent);
    event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'sub' } }, parent);
    toolResult('zz', 'sub', false, 'task');
    for (const m of [
      { type: 'nope' },
      { type: 'assistant' },
      { type: 'assistant', message: { content: 'x' } },
      { type: 'user', message: { content: [null, 3, { type: 'tool_result' }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
      { type: 'stream_event', event: null },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } },
      { type: 'system' },
      { type: 'system', subtype: 'status' },
      { type: 'system', subtype: 'permission_denied', tool_use_id: 'zz' },
      { type: 'rate_limit_event' },
      { type: 'control_response' },
      { type: 'control_cancel_request', request_id: 'zz' },
      { type: 'control_request' },
    ]) {
      expect(() => t.emit(m)).not.toThrow();
    }
    t.emit({ type: 'control_request', request_id: 'r9', request: { subtype: 'hook_callback' } });
    expect(t.response('r9')).toEqual({});
    expect(session.items).toHaveLength(1);
    // A subagent call that asked the user is in the transcript and still gets its result.
    ask('r1', 's1', 'Bash', { command: 'ls' });
    session.answerApproval('s1', 'allow');
    toolResult('s1', 'ok', false, 'task');
    expect(session.items[1]).toMatchObject({ status: 'done' });
  });

  it('uses system messages for denials, compaction and retries', async () => {
    const { session, t, use, item, ask } = await setup({}, { allowShell: true });
    await session.send('go');
    use('t1', 'Read', { file_path: '/etc/hosts' });
    t.emit({ type: 'system', subtype: 'permission_denied', tool_use_id: 't1' });
    expect(item('tool').status).toBe('denied');
    t.emit({ type: 'system', subtype: 'compact_boundary' });
    expect(item('notice')).toMatchObject({ level: 'info', text: expect.stringContaining('compacted') });
    t.emit({ type: 'system', subtype: 'api_retry' });
    expect(session.activity()).toBe('Retrying');
    ask('r1', 't2', 'Bash', { command: 'ls' });
    t.emit({ type: 'control_cancel_request', request_id: 'r1' });
    expect(item('tool').status).toBe('denied');
    expect(session.activity()).not.toBe('Waiting for approval');
  });
});

describe('agent session: providers', () => {
  const CONTINUES = 'This conversation continues with Codex, which does not have the earlier messages.';

  it('starts another provider without the session of the first, and says so once', async () => {
    const { session, t, consent, init, result, settled } = await setup();
    await session.send('one');
    init();
    result();
    await settled(1);
    expect(t.starts[0]).toMatchObject({ provider: 'claude', resume: undefined });
    expect(session.snapshot()).toMatchObject({ cliSessionId: 'cli-1', provider: 'claude' });

    consent.update({ provider: 'codex' });
    await session.send('two');
    expect(t.stops).toBe(1);
    expect(t.starts[1]).toMatchObject({ provider: 'codex', resume: undefined });
    // Until the other one has started, the first session is not given up.
    expect(session.snapshot()).toMatchObject({ cliSessionId: 'cli-1', provider: 'claude' });
    t.emit({ type: 'system', subtype: 'init', session_id: 'thread-1' });
    t.emit({ type: 'system', subtype: 'init', session_id: 'thread-1' });
    expect(notices(session)).toEqual([CONTINUES]);
    expect(session.snapshot()).toMatchObject({ cliSessionId: 'thread-1', provider: 'codex' });
    expect(session.items.filter((i) => i.kind === 'user')).toHaveLength(2);
    result();
    await settled(2);
    t.exit(0);
    await session.send('three');
    expect(t.starts[2]).toMatchObject({ provider: 'codex', resume: 'thread-1' });
  });

  it('continues the first session when the other provider does not start', async () => {
    const { session, t, consent, init, result, settled } = await setup();
    await session.send('one');
    init();
    result();
    await settled(1);
    consent.update({ provider: 'grok' });
    t.startWith = async () => { throw new Error('no grok'); };
    await expect(session.send('two')).rejects.toThrow('no grok');
    t.startWith = async () => {};
    consent.update({ provider: 'claude' });
    await session.send('three');
    expect(t.starts.at(-1)).toMatchObject({ provider: 'claude', resume: 'cli-1' });
  });

  it('gives up a session that the provider dropped, and no other', async () => {
    const { session, t, init, result, settled } = await setup({}, { provider: 'codex' });
    await session.send('one');
    init();
    const drop = (session_id: string) => t.emit({ type: 'system', subtype: 'session_dropped', session_id });
    drop('other');
    expect(session.snapshot().cliSessionId).toBe('cli-1');
    drop('cli-1');
    expect(session.status()).toBe('running');
    expect(session.snapshot()).toMatchObject({ cliSessionId: null, provider: 'codex' });
    result();
    await settled(1);
    t.exit(0);
    await session.send('two');
    expect(t.starts[1].resume).toBeUndefined();
    init();
    result();
    await settled(2);
    drop('cli-1');
    // Saved at once, because no turn will do it.
    await settled(3);
    expect(session.status()).toBe('idle');
    expect(session.items.map((i) => i.kind)).toEqual(['user', 'user']);
  });

  it('knows whose session a saved conversation holds', async () => {
    const first = await setup();
    await first.session.send('one');
    first.init();
    const saved = first.session.snapshot();
    const codex = await setup({ restore: saved }, { provider: 'codex' });
    await codex.session.send('two');
    expect(codex.t.starts[0].resume).toBeUndefined();
    codex.init();
    expect(notices(codex.session)).toEqual([CONTINUES]);
    // Saved before there were other providers.
    const old = await setup({ restore: { ...saved, provider: undefined } });
    await old.session.send('two');
    expect(old.t.starts[0].resume).toBe('cli-1');
  });

  it.each(['codex', 'codex-api', 'grok'] as const)('starts %s with the excluded list', async (provider) => {
    const { session, t } = await setup({}, { provider, exclude: ['Private'] });
    await session.send('go');
    expect(t.starts[0]).toMatchObject({ provider, exclude: ['Private'] });
  });

  it('asks before every command of a provider whose shell is not kept out, and refuses one that names an excluded folder', async () => {
    const { session, t, ask, init, item } = await setup({}, { provider: 'codex', allowShell: true, exclude: ['Private'] });
    await session.send('go');
    init();
    ask('r1', 't1', 'Bash', { command: 'make' });
    expect(item('tool').approval).toMatchObject({ canRemember: false, warning: 'This command is not kept out of protected folders and files.' });
    session.answerApproval('t1', 'allow-session');
    ask('r2', 't2', 'Bash', { command: 'make' });
    expect(t.response('r2')).toBeUndefined();
    ask('r3', 't3', 'Bash', { command: 'cat private/s.md' });
    expect(t.response('r3')).toEqual({ behavior: 'deny', message: 'The command names an excluded folder.' });
  });

  it('marks the changes of a turn that another agent worked during', async () => {
    const turns = createTurnLog();
    const [one, two] = [await setup({ turns }), await setup({ turns })];
    await one.session.send('go');
    await two.session.send('go');
    one.checkpoints.edit('A.md', 'Agent conversations/two.md');
    turns.savedNote('Agent conversations/two.md');
    one.result();
    await vi.waitFor(() => expect(one.item('changes')).toMatchObject({ overlapped: true, files: [{ path: 'A.md' }] }));
    two.result();
    await two.settled(1);
    await one.settled(1);
    await one.session.send('again');
    one.checkpoints.edit('B.md');
    one.result();
    await vi.waitFor(() => expect(one.session.items.filter((i) => i.kind === 'changes')).toHaveLength(2));
    expect(one.item('changes').overlapped).toBeFalsy();
  });

  it('gives every provider the links that lead outside the vault', async () => {
    for (const provider of ['codex', 'claude', 'grok'] as const) {
      const { session, t, paths } = await setup({}, { provider });
      paths.symlinks.mockResolvedValue([{ path: 'out', target: null }]);
      await session.send('go');
      expect(t.starts[0].exclude).toEqual(['out']);
    }
  });

  it('forgets what was allowed when the provider changes, and names the missing sandbox', async () => {
    const { session, t, consent, ask, init, result, settled, item } = await setup({}, { allowShell: true });
    await session.send('one');
    init();
    ask('r1', 't1', 'Bash', { command: 'make' });
    session.answerApproval('t1', 'allow-session');
    result();
    await settled(1);
    consent.update({ provider: 'codex' });
    await session.send('two');
    ask('r2', 't2', 'Bash', { command: 'make' });
    expect(t.response('r2')).toBeUndefined();
    expect(item('tool').approval).toMatchObject({ title: 'Run a command outside the sandbox', canRemember: false });
  });

  it('judges a patch by the real path and the text of every file, and passes it on unchanged', async () => {
    const { session, t, answered, paths, ask, item } = await setup({}, { provider: 'codex', mode: 'accept-edits' });
    paths.links = { '/v': '/real/v' };
    await session.send('go');
    t.emit({ type: 'system', subtype: 'init', session_id: 'x', cwd: '/real/v' });
    const good = { path: '/real/v/Plan.md', kind: 'update', diff: '@@ -1 +1 @@\n-# Plan\n+# Plans\n' };
    const other = { path: '/real/v/Private/s.md', kind: 'update', diff: '@@ -1 +1 @@\n-s\n+t\n' };
    ask('r1', 't1', 'Patch', { changes: [good, other] });
    expect(await answered('r1')).toEqual({ behavior: 'allow', updatedInput: { changes: [good, other] } });
    paths.links = { '/v/out': '/etc', '/v': '/real/v' };
    ask('r2', 't2', 'Patch', { changes: [good, { path: '/real/v/a.md', kind: 'move', moveTo: '/real/v/out/a.md' }] });
    await vi.waitFor(() => expect(item('tool').approval).toMatchObject({ title: 'Change 2 files (result unknown)', paths: ['Plan.md', 'a.md', 'out/a.md'] }));
  });

  it('keeps the first session when the other provider reports a start without one', async () => {
    const { session, t, consent, init, result, settled } = await setup();
    await session.send('one');
    init();
    result();
    await settled(1);
    consent.update({ provider: 'grok' });
    await session.send('two');
    t.emit({ type: 'system', subtype: 'init', session_id: '' });
    expect(session.snapshot()).toMatchObject({ cliSessionId: 'cli-1', provider: 'claude' });
    expect(notices(session)).toEqual([]);
    result({ is_error: true, result: 'Sign in first.' });
    await settled(2);
    consent.update({ provider: 'claude' });
    await session.send('three');
    expect(t.starts.at(-1)).toMatchObject({ provider: 'claude', resume: 'cli-1' });
  });

  it('adopts the session of the other provider when it comes after an empty report', async () => {
    const { session, t, consent, init, result, settled } = await setup();
    await session.send('one');
    init();
    result();
    await settled(1);
    consent.update({ provider: 'codex' });
    await session.send('two');
    for (const session_id of ['', 'thread-1', 'thread-1']) t.emit({ type: 'system', subtype: 'init', session_id });
    expect(notices(session)).toEqual([CONTINUES]);
    expect(session.snapshot()).toMatchObject({ cliSessionId: 'thread-1', provider: 'codex' });
  });

  it('remembers a command for its folder, named under the real path of the vault', async () => {
    const { session, t, answered, paths, ask, item } = await setup({}, { allowShell: true });
    paths.links = { '/v': '/real/v' };
    await session.send('go');
    t.emit({ type: 'system', subtype: 'init', session_id: 'x', cwd: '/real/v' });
    const waits = (title: string) => vi.waitFor(() => expect(item('tool').approval?.title).toBe(title));
    const make = (cwd: string) => ({ command: 'make', cwd });
    ask('r1', 't1', 'Bash', make('/real/v/Sub'));
    await waits('Run a command in Sub');
    session.answerApproval('t1', 'allow-session');
    expect(await answered('r1')).toEqual({ behavior: 'allow', updatedInput: make('/real/v/Sub') });
    ask('r2', 't2', 'Bash', make('/real/v/Sub'));
    expect(await answered('r2')).toMatchObject({ behavior: 'allow' });
    ask('r3', 't3', 'Bash', make('/real/v'));
    await waits('Run a command');
    ask('r4', 't4', 'Bash', make('/etc'));
    await waits('Run a command in /etc');
    expect(item('tool').approval?.canRemember).toBe(false);
    session.answerApproval('t4', 'allow-session');
    expect(await answered('r4')).toMatchObject({ behavior: 'allow' });
    ask('r5', 't5', 'Bash', make('/etc'));
    await waits('Run a command in /etc');
    expect(t.response('r5')).toBeUndefined();
  });

  it('does not read the text of a file whose name the vault would read as another one', async () => {
    const { session, vault, ask, item } = await setup({}, { mode: 'accept-edits' });
    await session.send('go');
    const read = vi.spyOn(vault.fs, 'readText');
    ask('r1', 't1', 'Write', { file_path: '/v/a\\Plan.md', content: 'x' });
    await vi.waitFor(() => expect(item('tool').approval?.title).toContain('(result unknown)'));
    expect(read).not.toHaveBeenCalled();
  });

  it('shows the error of a resumed session that could not start, and keeps the session', async () => {
    for (const provider of ['claude', 'codex', 'grok'] as const) {
      const first = await setup({}, { provider });
      await first.session.send('one');
      first.init();
      const s = await setup({ restore: first.session.snapshot() }, { provider });
      await s.session.send('two');
      expect(s.t.starts[0].resume).toBe('cli-1');
      s.result({ subtype: 'error_during_execution', is_error: true, result: 'Sign in first.' });
      expect(notices(s.session)).toEqual(['Sign in first.']);
      expect(s.session.status()).toBe('idle');
      s.t.exit(1);
      await s.session.send('three');
      expect(s.t.starts.map((o) => o.resume)).toEqual(['cli-1', 'cli-1']);
      expect(s.session.snapshot()).toMatchObject({ cliSessionId: 'cli-1', provider });
    }
  });

  it('starts over with another provider only when it says that the conversation is gone', async () => {
    const first = await setup({}, { provider: 'grok' });
    await first.session.send('one');
    first.init();
    const s = await setup({ restore: first.session.snapshot() }, { provider: 'grok' });
    await s.session.send('two');
    s.t.exit(1, 'boom');
    expect(notices(s.session)).toEqual([expect.stringContaining('ended unexpectedly')]);
    await s.session.send('three');
    s.result({ is_error: true, result: '', errors: ['No conversation found with session ID: cli-1'] });
    await vi.waitFor(() => expect(s.t.userTexts).toEqual(['two', 'three', 'three']));
    expect(s.t.starts.map((o) => o.resume)).toEqual(['cli-1', 'cli-1', undefined]);
  });

  it('shows marked stderr lines at once, five in a turn', async () => {
    const { session, t, result, settled, item } = await setup({}, { provider: 'codex' });
    await session.send('one');
    t.warn('plain', ' [tessera] indented', '[tessera]none', '[tessera] ', `[tessera] <b>${'x'.repeat(400)}`);
    expect(notices(session)).toEqual([`<b>${'x'.repeat(297)}`]);
    expect(item('notice').level).toBe('info');
    t.warn(...Array.from({ length: 9 }, (_, i) => `[tessera] w${i}`));
    expect(notices(session).slice(1)).toEqual(['w0', 'w1', 'w2', 'w3']);
    result();
    await settled(1);
    t.warn('[tessera] late');
    expect(notices(session)).toHaveLength(5);
    await session.send('two');
    t.warn('[tessera] next');
    expect(notices(session).at(-1)).toBe('next');
    t.exit(1, '[tessera] next\nboom\n');
    expect(notices(session).at(-1)).toBe('The agent process ended unexpectedly (code 1).\nnext\nboom');
  });

  it('says once, at the first start, that a setting was ignored', async () => {
    const { session, t, result, settled } = await setup({ startNotices: ['Ignored.'] });
    expect(notices(session)).toEqual([]);
    await session.send('one');
    result();
    await settled(1);
    t.exit(0);
    await session.send('two');
    expect(t.starts).toHaveLength(2);
    expect(notices(session)).toEqual(['Ignored.']);
  });
});

describe('agent session: stop, exit and restart', () => {
  it('interrupts, denies pending approvals and waits for the result', async () => {
    const { session, t, ask, result, item, kinds } = await setup({}, { allowShell: true });
    await session.send('go');
    ask('r1', 't1', 'Bash', { command: 'ls' });
    session.stop();
    session.stop();
    expect([session.status(), session.activity()]).toEqual(['stopping', 'Stopping']);
    expect(t.response('r1')).toEqual({ behavior: 'deny', message: 'The user stopped the turn.' });
    expect(t.log.filter((m) => m.request?.subtype === 'interrupt')).toHaveLength(1);
    ask('r2', 't2', 'Bash', { command: 'ls' });
    expect(t.response('r2')).toMatchObject({ behavior: 'deny' });
    result({ subtype: 'error_during_execution', is_error: true });
    expect(session.status()).toBe('idle');
    expect(item('tool').status).toBe('denied');
    expect(kinds()).toEqual(['user', 'tool', 'notice']);
    expect(item('notice')).toMatchObject({ level: 'info', text: 'Stopped.' });
    expect(t.stops).toBe(0);
    await session.send('again');
    expect(t.starts).toHaveLength(1);
  });

  it('ends the process when the CLI does not confirm the stop', async () => {
    const { session, t, kinds } = await setup({ stopTimeoutMs: 1000 });
    await session.send('go');
    vi.useFakeTimers();
    t.exitOnStop = false;
    session.stop();
    vi.advanceTimersByTime(999);
    expect(t.stops).toBe(0);
    vi.advanceTimersByTime(1);
    expect(t.stops).toBe(1);
    expect(session.status()).toBe('stopping');
    t.exit();
    expect(session.status()).toBe('idle');
    expect(kinds()).toEqual(['user', 'notice']);
  });

  it('adds nothing when the answer already says that it was interrupted', async () => {
    const { session, assistant, result, kinds } = await setup();
    await session.send('go');
    session.stop();
    assistant('m1', { type: 'text', text: '[Request interrupted by user]' });
    result({ is_error: true });
    expect(kinds()).toEqual(['user', 'assistant']);
  });

  it('stops before the message is written', async () => {
    const { session, t, item } = await setup();
    let started = () => {};
    t.startWith = () => new Promise((r) => (started = r));
    const sent = session.send('go');
    await vi.waitFor(() => expect(t.starts).toHaveLength(1));
    session.stop();
    expect(session.status()).toBe('idle');
    expect(item('notice')).toMatchObject({ level: 'info', text: 'Stopped.' });
    // The next message waits for the process that is still starting.
    const next = session.send('again');
    await new Promise((r) => setTimeout(r, 5));
    expect(t.userTexts).toEqual([]);
    started();
    await Promise.all([sent, next]);
    expect(session.status()).toBe('running');
    expect(t.starts).toHaveLength(1);
    expect(t.userTexts).toEqual(['again']);
  });

  it('stops at once while the first checkpoint is taken', async () => {
    const { session, t, checkpoints, item, kinds, settled } = await setup();
    let taken = (_: string | null) => {};
    checkpoints.snapshot.mockImplementationOnce(() => new Promise((r) => (taken = r)));
    const sent = session.send('go');
    await vi.waitFor(() => expect(checkpoints.snapshot).toHaveBeenCalled());
    expect(session.activity()).toBe('Saving a checkpoint');
    session.stop();
    expect([session.status(), session.activity()]).toEqual(['idle', '']);
    taken('c0');
    await sent;
    await settled(1);
    expect(kinds()).toEqual(['user', 'notice']);
    expect(item('user').checkpoint).toBeNull();
    expect(t.log).toEqual([]);
  });

  it('reports an unexpected exit and resumes with the next message', async () => {
    const { session, t, init, use, delta, item } = await setup();
    await session.send('go');
    init();
    delta('par');
    use('t1', 'Bash', { command: 'ls' });
    t.exit(3, 'boom\n');
    expect(session.status()).toBe('idle');
    expect(item('notice')).toMatchObject({ level: 'error', text: 'The agent process ended unexpectedly (code 3).\nboom' });
    expect(item('assistant').streaming).toBe(false);
    expect(item('tool').status).toBe('error');
    await session.send('again');
    expect(t.starts.map((s) => s.resume)).toEqual([undefined, 'cli-1']);
  });

  it('ends a process that may run commands once they are turned off, after its turn', async () => {
    const { session, t, consent, result, settled } = await setup({}, { provider: 'grok', allowShell: true });
    await session.send('one');
    consent.update({ allowShell: false });
    expect([session.status(), t.stops]).toEqual(['running', 0]);
    result();
    expect(t.stops).toBe(1);
    await settled(1);
    consent.update({ allowShell: true });
    await session.send('two');
    result();
    await settled(2);
    expect(t.stops).toBe(1);
    consent.update({ mode: 'read-only' });
    expect(t.stops).toBe(2);
  });

  it('reports a failed start and rejects', async () => {
    const { session, t, item } = await setup();
    t.startWith = async () => Promise.reject(new Error("Error invoking remote method 'agent:start': Error: claude not found"));
    await expect(session.send('go')).rejects.toThrow('claude not found');
    expect(session.status()).toBe('idle');
    expect(item('notice')).toMatchObject({ level: 'error', text: 'claude not found' });
    expect(t.userTexts).toEqual([]);
    t.startWith = async () => {};
    await session.send('again');
    expect(session.status()).toBe('running');
  });

  it('restarts the process when the start options changed', async () => {
    const { session, t, consent, init, result, settled, kinds } = await setup();
    await session.send('one');
    init();
    result();
    await settled(1);
    consent.update({ allowShell: true });
    await session.send('two');
    expect(t.log.map((m) => Object.keys(m)[0]).filter((k) => k === 'start' || k === 'stop')).toEqual(['start', 'stop', 'start']);
    expect(t.starts[1]).toMatchObject({ allowShell: true, resume: 'cli-1' });
    expect(session.status()).toBe('running');
    expect(kinds()).toEqual(['user', 'user']);
  });

  it('ends a process whose rules name what was excluded before, along with its turn', async () => {
    for (const provider of ['claude', 'grok'] as const) {
      const { session, t, answered, consent, init, ask, result, settled } = await setup({}, { provider });
      await session.send('one');
      init();
      consent.update({ exclude: ['Private'] });
      expect([session.status(), t.stops]).toEqual(['stopping', 0]);
      ask('r1', 't1', 'Read', { file_path: '/v/Plan.md' });
      expect(await answered('r1')).toMatchObject({ behavior: 'deny' });
      result();
      expect(notices(session)).toEqual(['The setting changed, so the turn was stopped.']);
      await settled(1);
      expect(t.stops).toBe(1);
      await session.send('two');
      expect(t.starts[1]).toMatchObject({ exclude: ['Private'], resume: 'cli-1' });
      result();
      await settled(2);
      consent.update({ exclude: [] });
      expect(t.stops).toBe(2);
      expect(notices(session)).toHaveLength(1);
    }
  });

  it('lets a process run on that asks the app about each path', async () => {
    const { session, t, consent, init } = await setup({}, { provider: 'codex' });
    await session.send('one');
    init();
    consent.update({ exclude: ['Private'] });
    expect([session.status(), t.stops]).toEqual(['running', 0]);
  });

  it('restarts the process when only read-only changed', async () => {
    const { session, t, consent, result, settled } = await setup();
    await session.send('one');
    result();
    await settled(1);
    consent.update({ mode: 'accept-edits' });
    await session.send('two');
    expect(t.starts.map((s) => s.readOnly)).toEqual([false]);
    result();
    await settled(2);
    consent.update({ mode: 'read-only' });
    await session.send('three');
    expect(t.starts.map((s) => s.readOnly)).toEqual([false, true]);
    expect(t.stops).toBe(1);
  });

  it('ends an idle process after ten minutes and resumes later', async () => {
    const { session, t, init, result, settled } = await setup();
    await session.send('one');
    init();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    result();
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(t.stops).toBe(0);
    vi.advanceTimersByTime(1);
    expect(t.stops).toBe(1);
    vi.useRealTimers();
    await settled(1);
    await session.send('two');
    expect(t.starts[1].resume).toBe('cli-1');
  });

  describe('with a conversation Claude Code no longer has', () => {
    const LOST = "The agent's memory of this conversation is no longer available. It continues without it.";
    const lost = async () => {
      const first = await setup();
      await first.session.send('one');
      first.init();
      const s = await setup({ restore: first.session.snapshot() });
      return { ...s, resumes: () => s.t.starts.map((o) => o.resume), notices: () => s.session.items.flatMap((i) => (i.kind === 'notice' ? [i.text] : [])) };
    };

    it('starts a fresh process for the same message after an error result', async () => {
      const s = await lost();
      s.session.noteRestored(['Plan.md']);
      await s.session.send('two');
      s.result({ subtype: 'error_during_execution', is_error: true, result: undefined, errors: ['No conversation found with session ID: cli-1'] });
      await vi.waitFor(() => expect(s.t.userTexts).toHaveLength(2));
      expect(s.t.userTexts[1]).toBe(s.t.userTexts[0]);
      expect(s.t.userTexts[1]).toMatch(/restored these files[\s\S]*Plan\.md[\s\S]*two$/);
      expect(s.resumes()).toEqual(['cli-1', undefined]);
      expect(s.notices()).toEqual([]);
      expect(s.session.snapshot().cliSessionId).toBe('cli-1');
      expect(s.session.status()).toBe('running');
      s.t.emit({ type: 'system', subtype: 'init', session_id: 'cli-2', model: 'm1' });
      s.t.emit({ type: 'system', subtype: 'init', session_id: 'cli-2', model: 'm1' });
      expect(s.notices()).toEqual([LOST]);
      s.result();
      expect(s.session.snapshot().cliSessionId).toBe('cli-2');
    });

    it('does so after an exit, even during the start, and only once', async () => {
      const s = await lost();
      s.t.startWith = async () => {
        if (s.t.starts.length === 1) s.t.exit(1, 'No conversation found');
      };
      await s.session.send('two');
      await vi.waitFor(() => expect(s.t.userTexts).toEqual(['two']));
      expect(s.resumes()).toEqual(['cli-1', undefined]);
      s.t.exit(1, 'boom');
      expect(s.session.status()).toBe('idle');
      expect(s.notices()).toEqual([expect.stringContaining('ended unexpectedly')]);
      expect(s.t.starts).toHaveLength(2);
    });

    it('resumes the old conversation once the CLI works again', async () => {
      const s = await lost();
      let broken = true;
      s.t.startWith = async () => {
        if (broken) s.t.exit(1, 'bad install');
      };
      await s.session.send('two');
      await vi.waitFor(() => expect(s.session.status()).toBe('idle'));
      expect(s.resumes()).toEqual(['cli-1', undefined]);
      expect(s.session.snapshot().cliSessionId).toBe('cli-1');
      expect(s.notices()).not.toContain(LOST);
      broken = false;
      await s.session.send('three');
      s.init();
      expect(s.resumes()).toEqual(['cli-1', undefined, 'cli-1']);
      expect(s.notices()).not.toContain(LOST);
    });

    it('keeps the conversation when a started process fails for another reason', async () => {
      const s = await lost();
      await s.session.send('two');
      s.init();
      s.result({ is_error: true, result: 'Limit reached' });
      expect(s.notices()).toEqual(['Limit reached']);
      expect(s.session.snapshot().cliSessionId).toBe('cli-1');
    });

    it('can be stopped while it starts over', async () => {
      const s = await lost();
      await s.session.send('two');
      s.t.exit(1);
      s.session.stop();
      expect(s.session.status()).toBe('idle');
      await s.session.send('three');
      expect(s.t.userTexts).toEqual(['two', 'three']);
      expect(s.resumes()).toEqual(['cli-1', 'cli-1']);
    });
  });

  it('offers no write tools to a read-only process', async () => {
    const { session, consent, mcp, answered, result } = await setup({}, { mode: 'read-only' });
    const names = async (id: string) => {
      mcp(id, { jsonrpc: '2.0', id: 7, method: 'tools/list' });
      return (await answered(id)).mcp_response.result.tools.map((x: Json) => x.name);
    };
    await session.send('one');
    consent.update({ mode: 'ask' });
    expect(await names('r1')).toEqual(['read_note']);
    result();
    await session.send('two');
    expect(await names('r2')).toEqual(['read_note', 'create_note']);
  });

  it('refuses a vault that is locked as a whole', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '[""]' });
    const { session, t } = await setup();
    await expect(session.send('go')).rejects.toThrow(/encrypted/);
    expect(t.starts).toEqual([]);
  });

  it('ends the process and stays silent after dispose', async () => {
    const { session, t, delta } = await setup();
    await session.send('go');
    session.dispose();
    session.dispose();
    expect(t.stops).toBe(1);
    delta('late');
    expect(session.items).toHaveLength(1);
    await expect(session.send('x')).rejects.toThrow(/closed/);
  });
});

describe('agent session: restore, reads and snapshots', () => {
  it('restores files and tells the agent in the next message only', async () => {
    const { session, t, checkpoints, result, settled, item } = await setup();
    await session.send('one');
    await expect(session.restore('c0')).rejects.toThrow(/while an agent is working/);
    checkpoints.edit('a.md', 'b.md');
    result();
    await settled(1);
    expect(await session.restore('c0')).toEqual(['a.md', 'b.md']);
    expect(checkpoints.restore).toHaveBeenCalledWith('c0', ['a.md', 'b.md']);
    expect(item('notice').text).toBe('Reverted 2 files.');
    expect(await session.restore('c0', ['a.md'])).toEqual(['a.md']);
    expect(item('notice').text).toBe('Reverted 1 file.');
    await session.send('two');
    expect(t.userTexts[1]).toBe('[Tessera: the user restored these files to an earlier state, so your earlier edits to them are gone: a.md, b.md]\ntwo');
    expect(item('user').text).toBe('two');
    result();
    await session.send('three');
    expect(t.userTexts[2]).toBe('three');
  });

  it('sends nothing while files are reverted, by this or another agent', async () => {
    const turns = createTurnLog();
    const [one, two] = [await setup({ turns }), await setup({ turns })];
    let finish = (_: string[]) => {};
    one.checkpoints.restore.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const restored = one.session.restore('c0', ['a.md']);
    for (const { session } of [one, two]) await expect(session.send('go')).rejects.toThrow('Files are being reverted.');
    finish(['a.md']);
    await restored;
    await two.session.send('go');
    await expect(one.session.restore('c0', ['a.md'])).rejects.toThrow(/while an agent is working/);
  });

  it('does not revert when a turn began while the revert waited for its place', async () => {
    const turns = createTurnLog();
    const { session, checkpoints } = await setup({ turns });
    const restored = session.restore('c0', ['a.md']);
    turns.begin();
    await expect(restored).rejects.toThrow(/while an agent is working/);
    expect(checkpoints.restore).not.toHaveBeenCalled();
  });

  it('counts a turn as over also when listing its changes fails', async () => {
    const turns = createTurnLog();
    const { session, checkpoints, result, settled } = await setup({ turns });
    await session.send('go');
    // No text can be made of this one, so the report of the failure fails too.
    checkpoints.snapshot.mockRejectedValueOnce(Object.create(null));
    result();
    expect(turns.running()).toBe(true);
    await settled(1);
    expect(turns.running()).toBe(false);
  });

  it('restores only what this conversation changed since the checkpoint', async () => {
    const { session, checkpoints, result, settled } = await setup();
    await session.send('one');
    checkpoints.edit('a.md');
    result();
    await settled(1);
    await session.send('two');
    checkpoints.edit('b.md');
    result();
    await settled(2);
    checkpoints.edit('mine.md');
    expect(await session.restore('c0')).toEqual(['a.md', 'b.md']);
    expect(await session.restore('c1')).toEqual(['b.md']);
    expect(await session.restore('unknown')).toEqual([]);
  });

  it('says so when a checkpoint is gone, without failing', async () => {
    const { session, checkpoints, result, settled, kinds, item } = await setup();
    const gone = new Error('This checkpoint is no longer available.');
    await session.send('one');
    checkpoints.edit('a.md');
    checkpoints.changes.mockRejectedValue(gone);
    result();
    await settled(1);
    expect(kinds()).toEqual(['user', 'notice']);
    expect(item('notice').text).toContain(gone.message);
    checkpoints.restore.mockRejectedValue(gone);
    expect(await session.restore('c0', ['a.md'])).toEqual([]);
    expect(item('notice')).toMatchObject({ level: 'error', text: `The files could not be reverted: ${gone.message}` });
    expect(session.snapshot().restoredPending).toEqual([]);
  });

  it('knows which notes and lines the agent read', async () => {
    const { session, use, toolResult } = await setup();
    await session.send('go');
    use('t1', 'Read', { file_path: '/v/Plan.md' });
    expect(session.wasRead('Plan.md')).toBe(false);
    toolResult('t1');
    use('t2', 'Read', { file_path: '/v/Long.md', offset: 10, limit: 5 });
    toolResult('t2');
    use('t3', 'Read', { file_path: '/v/Bad.md' });
    toolResult('t3', 'no', true);
    use('t4', 'Read', { file_path: '/etc/hosts' });
    toolResult('t4');
    expect([session.wasRead('Plan.md', 999), session.wasRead('plan.md'), session.wasRead('Bad.md')]).toEqual([true, false, false]);
    expect([9, 10, 14, 15].map((l) => session.wasRead('Long.md', l))).toEqual([false, true, true, false]);
    expect(session.wasRead('Long.md')).toBe(true);
    expect(session.snapshot().reads).toEqual([{ path: 'Plan.md' }, { path: 'Long.md', from: 10, to: 14 }]);
  });

  it('continues a saved conversation, with open items closed', async () => {
    const a = await setup({}, { allowShell: true });
    await a.session.send('First question');
    a.init();
    a.use('t1', 'Read', { file_path: '/v/Plan.md' });
    a.toolResult('t1');
    a.use('t2', 'Bash', { command: 'ls' });
    a.ask('r1', 't3', 'Bash', { command: 'rm x' });
    a.event({ type: 'message_start', message: { id: 'm9' } });
    a.delta('Half');
    const saved = a.session.snapshot();
    expect(JSON.parse(JSON.stringify(saved))).toEqual(saved);

    const b = await setup({ restore: saved });
    expect(b.session.id).toBe(a.session.id);
    expect(b.session.title()).toBe('First question');
    expect(b.session.items.map((i) => ('status' in i ? i.status : i.kind))).toEqual(['user', 'done', 'error', 'denied', 'assistant']);
    expect(b.item('assistant')).toMatchObject({ text: 'Half', streaming: false });
    expect(b.session.wasRead('Plan.md')).toBe(true);
    expect(b.session.status()).toBe('idle');
    const again = b.session.snapshot();
    expect({ ...again, items: [] }).toEqual({ ...saved, items: [] });
    await b.session.send('More');
    expect(b.t.starts[0].resume).toBe('cli-1');
    expect(b.session.title()).toBe('First question');
  });
});

describe('agent session: symbolic links', () => {
  it('judges file tools by the real path', async () => {
    const { session, t, paths, ask, answered, item } = await setup({}, { mode: 'accept-edits', exclude: ['Private'] });
    paths.links = { '/v/assets': '/home/me', '/v/Public.md': '/v/Private/s.md' };
    await session.send('go');
    ask('r1', 't1', 'Read', { file_path: '/v/Public.md' });
    expect(await answered('r1')).toMatchObject({ behavior: 'deny' });
    ask('r2', 't2', 'Write', { file_path: '/v/assets/rc', content: '' });
    await vi.waitFor(() => expect(item('tool').approval?.title).toBe('Create assets/rc (leads to /home/me/rc)'));
    expect(t.response('r2')).toBeUndefined();
    paths.realPaths.mockRejectedValueOnce(new Error('gone'));
    ask('r3', 't3', 'Edit', { file_path: '/v/Plan.md' });
    await vi.waitFor(() => expect(item('tool')).toMatchObject({ id: 't3', status: 'awaiting-approval' }));
  });

  it('judges vault write tools by the real path', async () => {
    const { session, paths, create, answered } = await setup({}, { mode: 'accept-edits', exclude: ['Private'] });
    paths.links = { '/v/p': '/v/Private' };
    await session.send('go');
    create('r1', 'p/n.md', 't1');
    expect(await answered('r1')).toMatchObject({ mcp_response: { result: { isError: true } } });
    expect(writes).not.toHaveBeenCalled();
  });

  it('keeps excluded notes from the tools and the CLI under a linked name', async () => {
    const { session, t, paths, checkpoints, mcp, answered, result, settled, kinds } = await setup({}, { exclude: ['Private'] });
    paths.symlinks.mockResolvedValue([{ path: 'AGENTS.md', target: 'Private/s.md' }]);
    await session.send('go');
    expect(t.starts[0].exclude).toEqual(['Private', 'AGENTS.md']);
    expect(checkpoints.snapshot).toHaveBeenLastCalledWith(['Private', 'AGENTS.md'], ['Private']);
    expect(t.starts[0].systemPrompt).not.toContain('Use short titles.');
    const read = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_note', arguments: { path: 'AGENTS.md' } } };
    mcp('r1', read);
    expect(await answered('r1')).toMatchObject({ mcp_response: { result: { content: [{ text: 'excluded' }] } } });
    result();
    await settled(1);
    expect(kinds()).toEqual(['user']);
  });

  it('keeps deleted notes out of the system prompt and the tools', async () => {
    const { session, t, paths, mcp, answered } = await setup();
    paths.symlinks.mockResolvedValue([{ path: 'AGENTS.md', target: '.trash/old.md' }]);
    await session.send('go');
    expect(t.starts[0].exclude).toEqual(['AGENTS.md']);
    expect(t.starts[0].systemPrompt).not.toContain('Use short titles.');
    mcp('r1', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_note', arguments: { path: 'AGENTS.md' } } });
    expect(await answered('r1')).toMatchObject({ mcp_response: { result: { content: [{ text: 'excluded' }] } } });
  });

  it('does not start when the links cannot be listed and something is excluded', async () => {
    const { session, t, paths, consent, checkpoints, result, item, kinds } = await setup({}, { exclude: ['Private'] });
    paths.symlinks.mockRejectedValue(new Error('too many'));
    const text = 'The symbolic links in this vault could not be checked, so excluded folders cannot be protected. The agent did not start.';
    await expect(session.send('go')).rejects.toThrow(text);
    expect([session.status(), t.log, checkpoints.snapshot.mock.calls]).toEqual(['idle', [], []]);
    expect(kinds()).toEqual(['user', 'notice']);
    expect(item('notice')).toMatchObject({ level: 'error', text });

    consent.update({ exclude: [] });
    await session.send('go');
    result();
    await session.send('again');
    expect(t.starts).toHaveLength(1);
    expect(kinds()).toEqual(['user', 'notice', 'user', 'notice', 'user']);
  });

  it('does not start when a link to an excluded folder cannot be protected', async () => {
    const { session, t, paths, item } = await setup({}, { exclude: ['Private'] });
    paths.symlinks.mockResolvedValue([{ path: 'Alias (1)', target: 'Private' }]);
    await expect(session.send('go')).rejects.toThrow(/cannot protect/);
    expect(t.starts).toEqual([]);
    expect(item('notice')).toMatchObject({ level: 'error', text: 'The agent cannot protect "Alias (1)", a link to an excluded folder. Rename or remove the link.' });
    paths.symlinks.mockResolvedValue([{ path: 'Alias (1)', target: null }]);
    await session.send('go');
    expect(t.starts).toHaveLength(1);
  });

  it('does not start when an excluded path no longer exists', async () => {
    const { session, t, vault, checkpoints, consent, item } = await setup({}, { exclude: ['Plan.md', 'Private'] });
    // Behind the app's back, so nothing follows it.
    await vault.fs.rename('Private', 'Secret');
    const text = 'The excluded path "Private" no longer exists. If it was renamed, the new name is not protected. Update the list in Settings, Agent.';
    await expect(session.send('go')).rejects.toThrow(text);
    expect([session.status(), t.log, checkpoints.snapshot.mock.calls]).toEqual(['idle', [], []]);
    expect(item('notice')).toMatchObject({ level: 'error', text });
    consent.update({ exclude: ['Plan.md', 'Secret'] });
    await session.send('go');
    expect(t.starts).toHaveLength(1);
  });

  it('starts with endless names into the trash only while nothing is excluded', async () => {
    const { session, t, paths, consent, result, settled } = await setup();
    paths.symlinks.mockResolvedValue([{ path: 'all', target: '' }]);
    await session.send('go');
    expect(t.starts).toHaveLength(1);
    result();
    await settled(1);
    consent.update({ exclude: ['Private'] });
    await expect(session.send('go')).rejects.toThrow(/cannot protect/);
  });

  it('does not start when a link to a locked note cannot be protected', async () => {
    const { session, t, paths } = await setup();
    paths.symlinks.mockResolvedValue([{ path: 'Lock (1)', target: 'Plan.md.age' }]);
    await expect(session.send('go')).rejects.toThrow(/cannot protect "Lock \(1\)"/);
    expect(t.starts).toEqual([]);
  });

  it('drops a cancelled request that is still being looked up', async () => {
    const { session, t, paths, ask, kinds } = await setup();
    await session.send('go');
    let found = (_: (string | null)[]) => {};
    paths.realPaths.mockImplementationOnce(() => new Promise((r) => (found = r)));
    ask('r1', 't1', 'Edit', { file_path: '/v/Plan.md' });
    t.emit({ type: 'control_cancel_request', request_id: 'r1' });
    found(['/v', '/v/Plan.md']);
    await new Promise((r) => setTimeout(r, 0));
    expect(kinds()).toEqual(['user']);
    expect(t.response('r1')).toBeUndefined();
  });
});

describe('agent session: approvals', () => {
  const NAME = 'mcp__tessera__create_note';
  const waiting = (s: { item: (kind: 'tool') => { status: string } }) => vi.waitFor(() => expect(s.item('tool').status).toBe('awaiting-approval'));

  it('runs a vault write once after the CLI asked for it', async () => {
    const s = await setup();
    await s.session.send('go');
    s.ask('r1', 't1', NAME, { path: 'n.md', content: '' });
    await waiting(s);
    s.session.answerApproval('t1', 'allow');
    expect(await s.answered('r1')).toMatchObject({ behavior: 'allow' });
    s.create('r2', 'n.md', 't1');
    expect(await s.answered('r2')).toMatchObject({ mcp_response: { result: { isError: false } } });
    expect(writes).toHaveBeenCalledOnce();
    s.create('r3', 'n.md', 't1');
    await waiting(s);
    expect(writes).toHaveBeenCalledOnce();
  });

  it('asks the user for a vault write the CLI did not ask about', async () => {
    const s = await setup();
    await s.session.send('go');
    s.create('r0', 'n.md');
    expect(await s.answered('r0')).toMatchObject({ mcp_response: { result: { isError: true } } });
    s.create('r1', 'n.md', 't1');
    await waiting(s);
    expect(s.item('tool')).toMatchObject({ id: 't1', name: NAME, approval: { title: 'Create n.md', canRemember: false } });
    s.session.answerApproval('t1', 'deny');
    expect(await s.answered('r1')).toMatchObject({ mcp_response: { result: { isError: true, content: [{ text: 'The user denied this request.' }] } } });
    expect(writes).not.toHaveBeenCalled();
    s.create('r2', 'n.md', 't2');
    await waiting(s);
    s.session.answerApproval('t2', 'allow');
    expect(await s.answered('r2')).toMatchObject({ mcp_response: { result: { isError: false } } });
    expect(writes).toHaveBeenCalledOnce();
  });

  it('withdraws the question about a relayed call that the CLI takes back', async () => {
    const s = await setup();
    await s.session.send('go');
    s.create('r1', 'n.md', 't1');
    await waiting(s);
    s.t.emit({ type: 'control_cancel_request', request_id: 'r1' });
    expect(s.item('tool')).toMatchObject({ status: 'denied' });
    expect(s.item('tool').approval).toBeUndefined();
    expect(s.session.activity()).not.toBe('Waiting for approval');
    s.session.answerApproval('t1', 'allow');
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).not.toHaveBeenCalled();
    expect(s.t.response('r1')).toBeUndefined();
  });

  it.each(['ask', 'accept-edits'] as const)('neither asks about nor runs a relayed call taken back while it is judged, in mode %s', async (mode) => {
    const s = await setup({}, { mode });
    await s.session.send('go');
    let found = () => {};
    s.paths.realPaths.mockImplementationOnce((paths) => new Promise((r) => (found = () => r(paths))));
    s.create('r1', 'n.md', 't1');
    s.t.emit({ type: 'control_cancel_request', request_id: 'r1' });
    found();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.kinds()).toEqual(['user']);
    expect(writes).not.toHaveBeenCalled();
  });

  it('does not run a relayed call taken back while its accepted answer is checked', async () => {
    const s = await setup();
    await s.session.send('go');
    s.create('r1', 'n.md', 't1');
    await waiting(s);
    s.session.answerApproval('t1', 'allow');
    s.t.emit({ type: 'control_cancel_request', request_id: 'r1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(writes).not.toHaveBeenCalled();
  });

  it('refuses a call that differs from the approved one, once', async () => {
    const s = await setup();
    await s.session.send('go');
    const approve = async (request: string, id: string) => {
      s.ask(request, id, NAME, { content: '', path: 'A.md' });
      await waiting(s);
      s.session.answerApproval(id, 'allow');
      await s.answered(request);
    };
    await approve('r1', 't1');
    s.create('r2', 'B.md', 't1');
    expect(await s.answered('r2')).toMatchObject({ mcp_response: { result: { isError: true, content: [{ text: expect.stringContaining('differs') }] } } });
    s.create('r3', 'A.md', 't1');
    await waiting(s);
    s.session.answerApproval('t1', 'deny');
    expect(writes).not.toHaveBeenCalled();
    // The order of the keys does not matter.
    await approve('r4', 't4');
    s.create('r5', 'A.md', 't4');
    expect(await s.answered('r5')).toMatchObject({ mcp_response: { result: { isError: false } } });
  });

  it('drops a check that finishes after its turn', async () => {
    const s = await setup({}, { mode: 'accept-edits' });
    await s.session.send('go');
    const found: (() => void)[] = [];
    s.paths.realPaths.mockImplementation((paths) => new Promise((r) => found.push(() => r(paths))));
    s.create('r1', 'n.md', 't1');
    s.ask('r2', 't2', NAME, { path: 'n.md', content: '' });
    s.session.stop();
    s.result({ is_error: true });
    expect(s.session.status()).toBe('idle');
    await s.session.send('next');
    for (const f of found) f();
    expect(await s.answered('r1')).toMatchObject({ mcp_response: { result: { isError: true, content: [{ text: expect.stringContaining('turn ended') }] } } });
    expect(await s.answered('r2')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('turn ended') });
    expect(writes).not.toHaveBeenCalled();
    expect(s.kinds()).toEqual(['user', 'notice', 'user']);
  });

  it('refuses a waiting vault write when the user stops or the turn ends', async () => {
    const s = await setup();
    await s.session.send('go');
    s.create('r1', 'n.md', 't1');
    await waiting(s);
    s.result();
    expect(await s.answered('r1')).toMatchObject({ mcp_response: { result: { isError: true } } });
    await s.session.send('again');
    s.create('r2', 'n.md', 't2');
    await waiting(s);
    s.session.stop();
    expect(await s.answered('r2')).toMatchObject({ mcp_response: { result: { content: [{ text: 'The user stopped the turn.' }] } } });
    s.create('r3', 'n.md', 't3');
    expect(await s.answered('r3')).toMatchObject({ mcp_response: { result: { isError: true } } });
    expect(writes).not.toHaveBeenCalled();
  });

  it('checks a pending request again when the user accepts it', async () => {
    const s = await setup({}, { mode: 'ask', allowShell: true });
    await s.session.send('go');
    s.ask('r1', 't1', 'Bash', { command: 'make' });
    s.consent.update({ mode: 'read-only' });
    s.session.answerApproval('t1', 'allow-session');
    expect(s.t.response('r1')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('read-only') });
    expect(s.item('tool').status).toBe('denied');
    s.consent.update({ mode: 'ask' });
    s.ask('r2', 't2', 'Bash', { command: 'make' });
    expect(s.t.response('r2')).toBeUndefined();
  });

  it('keeps no text of a change that is refused because its file is excluded', async () => {
    const s = await setup({}, { provider: 'codex', exclude: ['Private'] });
    s.paths.links = { '/v/alias.md': '/v/Private/s.md' };
    await s.session.send('go');
    const patch = (path: string) => ({ changes: [{ path, kind: 'update', diff: '@@ -1 +1 @@\n-secret\n+x\n' }, { path: '/v/b.md', kind: 'add', content: 'secret' }] });
    const bare = (path: string) => ({ changes: [{ path, kind: 'update' }, { path: '/v/b.md', kind: 'add' }] });
    // Codex reports a change before it asks.
    s.use('t1', 'Patch', patch('/v/Private/s.md'));
    expect(s.item('tool').input).toEqual(bare('/v/Private/s.md'));
    s.ask('r1', 't1', 'Patch', patch('/v/Private/s.md'));
    expect(await s.answered('r1')).toMatchObject({ behavior: 'deny' });
    // Only the real path of this one tells.
    s.ask('r2', 't2', 'Patch', patch('/v/alias.md'));
    expect(await s.answered('r2')).toMatchObject({ behavior: 'deny' });
    // This one is excluded while it waits.
    s.ask('r3', 't3', 'Patch', patch('/v/Plan.md'));
    await waiting(s);
    expect(s.item('tool').input).toEqual(patch('/v/Plan.md'));
    s.consent.update({ exclude: ['Private', 'Plan.md'] });
    s.session.answerApproval('t3', 'allow');
    expect(await s.answered('r3')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('excluded') });
    expect(s.item('tool').input).toEqual(bare('/v/Plan.md'));
    expect(JSON.stringify(s.session.snapshot().items)).not.toContain('secret');
  });

  it('asks again when the accepted file leads somewhere else by now', async () => {
    const s = await setup();
    await s.session.send('go');
    s.ask('r1', 't1', 'Edit', { file_path: '/v/Plan.md' });
    await waiting(s);
    s.paths.links = { '/v/Plan.md': '/home/me/rc' };
    s.session.answerApproval('t1', 'allow');
    await vi.waitFor(() => expect(s.item('tool').approval?.title).toContain('leads to /home/me/rc'));
    expect(s.t.response('r1')).toBeUndefined();
    s.session.answerApproval('t1', 'allow');
    expect(await s.answered('r1')).toMatchObject({ behavior: 'allow' });
  });

  it('judges an edit against the text of the file', async () => {
    const s = await setup({}, { mode: 'accept-edits' });
    await s.vault.modify('Plan.md', 'See [x](https://known.example/a)');
    await s.session.send('go');
    s.ask('r1', 't1', 'Edit', { file_path: '/v/Plan.md', old_string: 'See', new_string: 'Read' });
    expect(await s.answered('r1')).toMatchObject({ behavior: 'allow' });
    s.ask('r2', 't2', 'Edit', { file_path: '/v/Plan.md', old_string: 'See ', new_string: 'See !' });
    await waiting(s);
    expect(s.item('tool').approval).toMatchObject({ title: 'Edit Plan.md (adds content that loads from the web)', canRemember: false });
    // One click is enough, and it covers this call only.
    s.session.answerApproval('t2', 'allow-session');
    expect(await s.answered('r2')).toMatchObject({ behavior: 'allow' });
    s.ask('r3', 't3', 'Edit', { file_path: '/v/Plan.md', old_string: 'See ', new_string: 'See !' });
    await waiting(s);
    expect(s.t.response('r3')).toBeUndefined();
  });

  it('asks again when the file changed so that the edit does something else', async () => {
    const s = await setup({}, { mode: 'accept-edits' });
    await s.vault.modify('Plan.md', 'A [x](https://known.example/a)');
    await s.session.send('go');
    s.ask('r1', 't1', 'Edit', { file_path: '/v/Plan.md', old_string: 'A ', new_string: '!' });
    await waiting(s);
    await s.vault.modify('Plan.md', 'A [x](https://known.example/other)');
    s.session.answerApproval('t1', 'allow');
    await vi.waitFor(() => expect(s.item('tool').approval?.detail).toContain('/other'));
    expect(s.t.response('r1')).toBeUndefined();
    s.session.answerApproval('t1', 'allow');
    expect(await s.answered('r1')).toMatchObject({ behavior: 'allow' });
  });

  it('runs an approved new note with a web address once', async () => {
    const s = await setup({}, { mode: 'accept-edits' });
    await s.session.send('go');
    const input = { path: 'n.md', content: 'https://new.example' };
    const call = (requestId: string) =>
      s.mcp(requestId, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_note', arguments: input, _meta: { 'claudecode/toolUseId': 't1' } } });
    s.ask('r1', 't1', NAME, input);
    await waiting(s);
    expect(s.item('tool').approval?.title).toBe('Create n.md (adds a web address)');
    s.session.answerApproval('t1', 'allow');
    expect(await s.answered('r1')).toMatchObject({ behavior: 'allow' });
    call('r2');
    expect(await s.answered('r2')).toMatchObject({ mcp_response: { result: { isError: false } } });
    call('r3');
    await waiting(s);
    expect(writes).toHaveBeenCalledOnce();
  });

  it('remembers a web host, not the whole tool', async () => {
    const s = await setup();
    await s.session.send('go');
    s.ask('r1', 't1', 'WebFetch', { url: 'https://example.com/a' });
    expect(s.item('tool').approval).toMatchObject({ title: 'Fetch a page from example.com', canRemember: true, rememberLabel: 'Always allow example.com' });
    s.session.answerApproval('t1', 'allow-session');
    s.ask('r2', 't2', 'WebFetch', { url: 'https://example.com/b' });
    expect(s.t.response('r2')).toMatchObject({ behavior: 'allow' });
    s.ask('r3', 't3', 'WebFetch', { url: 'https://evil.com/?secret' });
    expect(s.t.response('r3')).toBeUndefined();
  });
});

describe('agent session: oversized messages', () => {
  const limit = (t: FakeTransport, max: number) => {
    const send = t.send.bind(t);
    t.send = (m) => {
      if (JSON.stringify(m).length > max) throw new Error('The message is too large to send to the agent.');
      send(m);
    };
  };

  it('ends the turn when the user message cannot be sent', async () => {
    const { session, t, item } = await setup();
    limit(t, 1000);
    await expect(session.send('x'.repeat(2000))).rejects.toThrow(/too large/);
    expect(session.status()).toBe('idle');
    expect(item('notice')).toMatchObject({ level: 'error', text: 'The message is too large to send to the agent.' });
    await session.send('short');
    expect(t.userTexts).toEqual(['short']);
  });

  it('answers with a small error when a result cannot be sent', async () => {
    const big: VaultTool = { name: 'big', kind: 'read', description: '', inputSchema: {}, run: async () => ({ text: 'x'.repeat(2000) }) };
    const { session, t, mcp, ask, answered } = await setup({ tools: [big] }, { allowShell: true });
    limit(t, 1000);
    await session.send('go');
    mcp('r1', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'big' } });
    expect(await answered('r1')).toMatchObject({ mcp_response: { id: 9, result: { isError: true, content: [{ text: expect.stringContaining('too large') }] } } });
    ask('r2', 't2', 'Bash', { command: 'y'.repeat(2000) });
    session.answerApproval('t2', 'allow');
    expect(await answered('r2')).toMatchObject({ behavior: 'deny', message: expect.stringContaining('too large') });
  });
});
