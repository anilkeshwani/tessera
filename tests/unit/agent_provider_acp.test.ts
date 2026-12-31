import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMcpHttpServer, type McpHttpServer } from '../../electron/agent/providers/acp_http';
import { type AcpOptions, acpTranslator } from '../../electron/agent/providers/acp_translator';
import { grokArgs, grokProvider, missingSandbox } from '../../electron/agent/providers/grok';
import { describeGrokTool, grokRawResult } from '../../electron/agent/providers/grok_tools';
import type { ProviderContext, Translator } from '../../electron/agent/providers/types';
import type { AgentStartOptions } from '../../src/platform/agentNative';

const FAKE = fileURLToPath(new URL('../fixtures/agent/fake_acp.mjs', import.meta.url));
const SERVER = 'tessera_0a1b2c3d';
const SESSION = '3f1c1c56-6a36-4a0e-9d57-0d3a5a0c0001';

type Line = Record<string, any>;

const BASE = { vaultId: 'v', exclude: [], allowShell: true, allowWeb: true, readOnly: false, sandboxShell: false, systemPrompt: '' } as unknown as AgentStartOptions;

let root: string;
const running: { child: ChildProcess; translator: Translator }[] = [];

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-acp-')));
});
afterEach(() => {
  for (const { child, translator } of running.splice(0)) {
    translator.dispose();
    child.kill('SIGKILL');
  }
  fs.rmSync(root, { recursive: true, force: true });
});

interface Harness {
  lines: Line[];
  toAgent: Line[];
  warnings: string[];
  translator: Translator;
  send(line: Line): void;
  prompt(text: string): Promise<Line[]>;
  until<T>(find: () => T | undefined): Promise<T>;
  interrupt(): void;
}

type Answer = (request: Line) => Line | undefined;
const allow: Answer = (r) => ({ behavior: 'allow', updatedInput: r.input });

function start(o: { opts?: Partial<AgentStartOptions>; options?: Partial<AcpOptions>; env?: Record<string, string>; answer?: Answer; mcp?: (message: Line) => Line | undefined } = {}): Harness {
  const ctx: ProviderContext = { opts: { ...BASE, ...o.opts }, vaultRoot: root, realRoot: root };
  const child = spawn(process.execPath, [FAKE], { cwd: root, env: { ...process.env, FAKE_ACP_SESSION: SESSION, ...o.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdin.on('error', () => {});
  const h: Harness = {
    lines: [],
    toAgent: [],
    warnings: [],
    translator: undefined as unknown as Translator,
    send: (line) => h.translator.rendererLine(JSON.stringify(line)),
    async prompt(text) {
      const from = h.lines.length;
      h.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '' });
      await h.until(() => h.lines.slice(from).find((l) => l.type === 'result'));
      return h.lines.slice(from);
    },
    async until(find) {
      for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) {
        const hit = find();
        if (hit !== undefined) return hit;
      }
      throw new Error(`Timed out. Lines:\n${h.lines.map((l) => JSON.stringify(l)).join('\n')}`);
    },
    interrupt: () => h.send({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } }),
  };
  const mcp = o.mcp ?? ((m) => ({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `ran ${m.params?.name}` }] } }));
  h.translator = acpTranslator(
    {
      toChild(line) {
        h.toAgent.push(JSON.parse(line));
        child.stdin.write(`${line}\n`);
      },
      toRenderer(line) {
        const m = JSON.parse(line) as Line;
        h.lines.push(m);
        if (m.type !== 'control_request') return;
        const response = m.request.subtype === 'mcp_message' ? mcp(m.request.message) : (o.answer ?? allow)(m.request);
        if (!response) return;
        const body = m.request.subtype === 'mcp_message' ? { mcp_response: response } : response;
        setTimeout(() => h.send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: body } }));
      },
      warn: (text) => h.warnings.push(text),
    },
    ctx,
    { label: 'Grok', serverName: SERVER, resume: 'session/resume', serversSettled: '_x.ai/mcp_initialized', describe: describeGrokTool(SERVER), rawResult: grokRawResult, isLostSession: (e) => (e.data as Line)?.code === 'FS_NOT_FOUND', ...o.options },
  );
  let partial = '';
  child.stdout.on('data', (d) => {
    const parts = (partial + d).split('\n');
    partial = parts.pop()!;
    for (const line of parts) h.translator.childLine(line);
  });
  running.push({ child, translator: h.translator });
  h.translator.start();
  h.send({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: null } });
  return h;
}

const blocks = (lines: Line[], type: string) => lines.filter((l) => l.type === 'assistant' || l.type === 'user').flatMap((l) => l.message.content.filter((b: Line) => b.type === type));
const asked = (lines: Line[]) => lines.filter((l) => l.request?.subtype === 'can_use_tool').map((l) => l.request);
const result = (lines: Line[]) => lines.find((l) => l.type === 'result')!;
const outcomes = (h: Harness) => h.toAgent.flatMap((m) => (m.result?.outcome ? [m.result.outcome.optionId ?? m.result.outcome.outcome] : []));
const withdrawn = (h: Harness) => h.lines.filter((l) => l.type === 'control_cancel_request').map((l) => l.request_id);
const answerLate = (h: Harness, request_id: string) =>
  h.send({ type: 'control_response', response: { subtype: 'success', request_id, response: { mcp_response: { result: { content: [{ type: 'text', text: 'too late' }] } } } } });

describe('the ACP translator', () => {
  it('answers the handshake and streams text', async () => {
    const h = start();
    expect(h.lines[0]).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: 'init', response: { commands: [] } } });
    const lines = await h.prompt('say: hello there');
    const init = lines.find((l) => l.subtype === 'init')!;
    expect(init).toMatchObject({ type: 'system', cwd: root, model: 'fake-1' });
    expect(init.session_id).toMatch(/^[0-9a-f-]{36}$/);
    const deltas = lines.flatMap((l) => (l.event?.type === 'content_block_delta' ? [l.event.delta.text] : []));
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join('')).toBe('hello there');
    const started = lines.find((l) => l.event?.type === 'message_start')!;
    const whole = lines.find((l) => l.type === 'assistant')!;
    expect(whole.message).toMatchObject({ id: started.event.message.id, content: [{ type: 'text', text: 'hello there' }], usage: { input_tokens: 1234 } });
    expect(result(lines)).toMatchObject({
      subtype: 'success',
      is_error: false,
      session_id: init.session_id,
      total_cost_usd: 0,
      usage: { input_tokens: 200, output_tokens: 50, cache_read_input_tokens: 800 },
      modelUsage: { 'fake-1': { contextWindow: 256000 } },
    });
    expect(h.toAgent[0].params.clientCapabilities).toEqual({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  });

  it('continues a session, sets its mode and model and drops the replayed history', async () => {
    const h = start({ opts: { resume: SESSION }, options: { resume: 'session/load', mode: 'ask', resumedConfig: [{ configId: 'model', value: 'fake-2' }] } });
    const lines = await h.prompt('mode');
    expect(blocks(h.lines, 'text').map((b) => b.text)).toEqual(['ask']);
    expect(lines.find((l) => l.subtype === 'init')).toMatchObject({ session_id: SESSION, model: 'fake-2' });
    expect(result(lines).modelUsage).toEqual({ 'fake-2': { contextWindow: 128000 } });
  });

  it('reports an unknown session in the words the renderer looks for', async () => {
    const lines = await start({ opts: { resume: '00000000-0000-4000-8000-000000000000' } }).prompt('say: hi');
    expect(lines.some((l) => l.subtype === 'init')).toBe(false);
    expect(result(lines)).toMatchObject({ subtype: 'error_during_execution', is_error: true, errors: [expect.stringContaining('No conversation found with session ID')] });
  });

  it.each([[undefined], [SESSION]])('reports no start when the session fails to start (resume: %s)', async (resume) => {
    const lines = await start({ opts: { resume }, env: { FAKE_ACP_START_ERROR: 'Cannot use this model: x' } }).prompt('say: hi');
    expect(lines.some((l) => l.subtype === 'init')).toBe(false);
    expect(result(lines)).toMatchObject({ is_error: true, result: 'Invalid params: Cannot use this model: x' });
  });

  it('tries to start again with each message after a failed start', async () => {
    const h = start({ env: { FAKE_ACP_START_FAILURES: '3' } });
    const starts = () => h.toAgent.filter((m) => m.method === 'session/new').length;
    await h.until(() => (starts() === 1 ? true : undefined));
    const first = h.prompt('say: one');
    const both = [await first, await h.prompt('say: two')];
    expect(both.map((lines) => result(lines).result)).toEqual(['Not signed in', 'Not signed in']);
    const before = starts();
    let lines = await h.prompt('say: three');
    // The first message can arrive before or after the attempt made on initialization has failed.
    if (result(lines).is_error) lines = await h.prompt('say: three');
    expect(result(lines)).toMatchObject({ subtype: 'success' });
    expect(lines.find((l) => l.subtype === 'init')!.session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(starts()).toBe(4);
    expect(before).toBeLessThan(4);
    await h.prompt('say: four');
    expect(starts()).toBe(4);
    expect(h.toAgent.filter((m) => m.method === 'initialize')).toHaveLength(4);
  });

  it('never makes two attempts to start at once', async () => {
    const h = start({ env: { FAKE_ACP_START_FAILURES: '1' } });
    for (const text of ['say: one', 'say: two']) h.send({ type: 'user', message: { role: 'user', content: text } });
    expect(h.toAgent.filter((m) => m.method === 'initialize')).toHaveLength(1);
    await h.until(() => h.lines.filter((l) => l.type === 'result')[1]);
    expect(h.lines.filter((l) => l.type === 'result').map((l) => l.is_error)).toEqual([true, false]);
    expect(h.toAgent.filter((m) => m.method === 'session/new')).toHaveLength(2);
  });

  it('refuses an agent with another protocol version', async () => {
    expect(result(await start({ env: { FAKE_ACP_PROTOCOL: '2' } }).prompt('say: hi')).result).toContain('another version');
  });

  it('asks before a write and reports the call and its result', async () => {
    const h = start();
    const lines = await h.prompt('say: writing\nwrite: a.md some text\nsay: done');
    const input = { file_path: path.join(root, 'a.md'), content: 'some text' };
    const [use] = blocks(lines, 'tool_use');
    expect(use).toMatchObject({ name: 'Write', input });
    expect(use.id).toMatch(/^toolu_[A-Za-z0-9_-]+$/);
    expect(asked(lines)).toEqual([{ subtype: 'can_use_tool', tool_name: 'Write', input, tool_use_id: use.id }]);
    expect(blocks(lines, 'tool_result')).toEqual([{ type: 'tool_result', tool_use_id: use.id, content: 'The file a.md has been created.', is_error: false }]);
    expect(blocks(lines, 'text').map((b) => b.text)).toEqual(['writing', 'done']);
    expect(lines.findIndex((l) => l.type === 'assistant' && l.message.content[0]?.text === 'writing')).toBeLessThan(lines.findIndex((l) => l.type === 'assistant' && l.message.content[0]?.type === 'tool_use'));
    expect(outcomes(h)).toEqual(['allow-once']);
    expect(fs.readFileSync(input.file_path, 'utf8')).toBe('some text');
  });

  it('rejects a denied write, after which Grok ends the turn', async () => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt('write: a.md text\nsay: never');
    expect(outcomes(h)).toEqual(['reject-once']);
    expect(blocks(lines, 'tool_result')[0]).toMatchObject({ is_error: true });
    expect(result(lines)).toMatchObject({ subtype: 'success', is_error: false });
    expect(fs.existsSync(path.join(root, 'a.md'))).toBe(false);
  });

  it('does not run a call whose approved input differs', async () => {
    const h = start({ answer: () => ({ behavior: 'allow', updatedInput: { command: 'echo other' } }) });
    await h.prompt('run: echo hi');
    expect(outcomes(h)).toEqual(['reject-once']);
  });

  it('maps commands, searches, fetches, deletions and unknown tools', async () => {
    fs.writeFileSync(path.join(root, 'old.md'), 'x');
    const h = start();
    const lines = await h.prompt('run: echo hi\nrun: exit 3\ngrep: word\nfetch: https://example.com/a\ndelete: old.md\nodd: {"prompt":"a cat"}');
    const file_path = path.join(root, 'old.md');
    expect(blocks(lines, 'tool_use').map(({ name, input }) => [name, input])).toEqual([
      ['Bash', { command: 'echo hi', description: 'A command' }],
      ['Bash', { command: 'exit 3', description: 'A command' }],
      ['Grep', { pattern: 'word', path: root }],
      ['WebFetch', { url: 'https://example.com/a' }],
      ['Delete', { file_path }],
      ['Grok', { title: 'Generate image', prompt: 'a cat' }],
    ]);
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Bash', { command: 'echo hi', description: 'A command' }],
      ['Bash', { command: 'exit 3', description: 'A command' }],
      ['Read', { file_path: root, pattern: 'word' }],
      ['WebFetch', { url: 'https://example.com/a' }],
      ['Delete', { file_path }],
      ['Grok', { title: 'Generate image', prompt: 'a cat' }],
    ]);
    expect(blocks(lines, 'tool_result').map((b) => [b.content, b.is_error])).toEqual([['hi\n', false], ['', true], ['Note.md:3:word', false], ['Page', false], ['Deleted', false], ['Done', false]]);
  });

  it('asks about a search as a read of its folder, with what is searched', async () => {
    const h = start();
    const grep = { variant: 'Grep', pattern: 'word', path: path.join(root, 'sub'), glob: '*.md' };
    const lines = await h.prompt(`ask: grep search ${JSON.stringify(grep)}\nask: grep search {"pattern":"word","glob":null}\nask: glob other ${JSON.stringify({ target_directory: `${root}/*.md` })}`);
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Read', { file_path: grep.path, pattern: 'word', glob: '*.md' }],
      ['Read', { file_path: root, pattern: 'word' }],
      ['Read', { file_path: root, pattern: '*.md', glob: '*.md' }],
    ]);
    expect(outcomes(h)).toEqual(['allow-once', 'allow-once', 'allow-once']);
  });

  const folder = (p: string) => p.replace('ROOT', root);
  it.each([
    ...['.trash/**', '**/.TRASH/*', '{.trash,x}/**', '../**', 'a/../b', 'Trash/*', '[.]obsidian/**', '\\.trash/**', 'sub/.git/*', '/etc/**', '~/x/*', '*', '**', '**/*', 'sub/**', '?trash/*.md', '*trash/*.md', '*/*.md', '!*.md', 'trash/*.md', 'sub/Trash/a.md', '*.trash', 'a..md', '*.{md,txt}', '*.m?', 'C:/x/*.md', '/x/*.md', 'sub', 'é/*.md'].map((glob) => ['ROOT', glob]),
    ...['ROOT/.trash/..', 'ROOT/.trash/../sub', 'ROOT/.trash-notes', 'ROOT/sub/../../x', 'ROOT/{a,b}', 'ROOT/TRASH', '.', '..', 'a\\b'].map((p) => [p, '*.md']),
  ])('asks about a search of %s for %s as a tool that is never remembered', async (dir, glob) => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt(`ask: grep search ${JSON.stringify({ pattern: 'word', path: folder(dir), glob })}`);
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([['Grok', { search: 'word', glob, folder: folder(dir) }]]);
    expect(outcomes(h)).toEqual(['reject-once']);
  });

  it('keeps a search inside the trash a read of that folder, which the policy refuses', async () => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt(`ask: grep search ${JSON.stringify({ pattern: 'word', path: `${root}/.trash`, glob: '*.md' })}`);
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([['Read', { file_path: `${root}/.trash`, pattern: 'word' }]]);
  });

  it('judges the glob of a search for names, with or without a folder', async () => {
    const lines = await start().prompt(
      [{ glob_pattern: '.trash/**' }, { glob_pattern: '/etc/*', target_directory: root }, { glob_pattern: '**/*.md', target_directory: root }].map((raw) => `ask: glob search ${JSON.stringify(raw)}`).join('\n'),
    );
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Grok', { search: '.trash/**', glob: '.trash/**', folder: root }],
      ['Grok', { search: '/etc/*', glob: '/etc/*', folder: root }],
      ['Read', { file_path: root, pattern: '**/*.md', glob: '**/*.md' }],
    ]);
  });

  it('judges the glob of a search that asks only to read its folder, also when the glob is reported late', async () => {
    const lines = await start().prompt('grep: word .trash/**\nlategrep: word .trash/**\ngrep: word *.md');
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Grok', { search: 'word', glob: '.trash/**', folder: root }],
      ['Grok', { search: 'word', glob: '.trash/**', folder: root }],
      ['Read', { file_path: root, pattern: 'word', glob: '*.md' }],
    ]);
  });

  it('asks about a search it cannot read, also when Grok asks only to read its folder', async () => {
    const lines = await start().prompt('oddgrep: word');
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Grok', { requested: { name: 'Read', input: { file_path: root } }, reported: { name: 'Grok', input: expect.objectContaining({ glob: ['.trash/**'] }) } }],
    ]);
  });

  it.each(['*.md', '**/*.md', 'note.md', 'my-note_2.v1.md', 'sub/*.md', 'sub/My notes/**/*.md', 'sub/note.md', 'trash.md', 'trashed/*.md', ''])('takes a search for "%s" for a read of its folder', async (glob) => {
    const lines = await start().prompt(`ask: grep search ${JSON.stringify({ pattern: '.trash|a?', path: root, glob })}`);
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([['Read', { file_path: root, pattern: '.trash|a?', ...(glob ? { glob } : {}) }]]);
  });

  /** A call reported as one thing and asked about as another. Without `name` the request names no tool. */
  const report = (raw: Line, rawInput: Line, o: { name?: string; kind?: string; as?: string; asKind?: string } = {}) =>
    `report: ${JSON.stringify({ name: o.name ?? 'grep', kind: o.kind ?? 'search', raw, ask: { kind: o.asKind ?? 'search', rawInput, _meta: o.as ? { 'x.ai/tool': { name: o.as } } : {} } })}`;
  const names = (lines: Line[]) => asked(lines).map((r) => r.tool_name);

  it.each<[string, Line, Line, Parameters<typeof report>[2]]>([
    ['another glob', { pattern: 'a', glob: '*.md' }, { pattern: 'a', glob: '*.txt' }, { as: 'grep' }],
    ['a glob that only the report names', { pattern: 'a', glob: '.trash/**' }, { pattern: 'a' }, { as: 'grep' }],
    ['another pattern', { pattern: 'a' }, { pattern: 'b' }, { as: 'grep' }],
    ['another folder', { pattern: 'a', path: 'sub' }, { pattern: 'a' }, { as: 'grep' }],
    ['another folder to read', { pattern: 'a' }, { target_file: 'sub' }, { as: 'read_file', asKind: 'read' }],
    ['another search tool', { pattern: '*.md' }, { pattern: '*.md' }, { as: 'glob' }],
    ['a command', { pattern: 'a' }, { command: 'ls' }, { as: 'run_terminal_command', asKind: 'execute' }],
    ['a readable search after an unreadable one', { pattern: 'a', glob: ['x'] }, { pattern: 'a' }, { as: 'grep' }],
  ])('shows both the report and the request when the request names %s', async (_, raw, rawInput, o) => {
    const [request, ...rest] = asked(await start().prompt(report(raw, rawInput, o)));
    expect(rest).toEqual([]);
    expect(request).toMatchObject({ tool_name: 'Grok', input: { requested: { input: expect.any(Object) }, reported: { input: raw } } });
  });

  it.each<[string, Line, string, string, Line]>([
    ['a text search', { pattern: 'a', path: null, glob: '*.md', '-C': 2, '-i': true, type: null, multiline: false }, 'grep', '', { file_path: 'ROOT', pattern: 'a', glob: '*.md' }],
    ['a search for names', { target_directory: '**/Linker.md' }, 'glob', '', { file_path: 'ROOT', pattern: '**/Linker.md', glob: '**/Linker.md' }],
    ['a search below a folder', { target_directory: 'daily/*.md' }, 'glob', 'daily', { file_path: 'daily', pattern: '*.md', glob: '*.md' }],
    ['a list of a folder', { target_directory: 'daily' }, 'glob', 'daily', { file_path: 'daily', pattern: '*' }],
    ['a list of all below a folder', { target_directory: 'daily/**/*' }, 'glob', 'daily', { file_path: 'daily', pattern: '**/*', glob: '**/*' }],
  ])('takes %s as Grok reports and requests it for a plain search', async (_, raw, name, target_file, input) => {
    const lines = await start().prompt(report(raw, { variant: 'ReadFile', target_file }, { name, kind: name === 'grep' ? 'search' : 'other', as: 'read_file', asKind: 'read' }));
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([['Read', { ...input, file_path: String(input.file_path).replace('ROOT', root) }]]);
  });

  it.each<[string, Line, string]>([
    ['everything in the vault folder', { target_directory: '**/*' }, ''],
    ['a dot folder', { target_directory: '.obsidian/*' }, '.obsidian'],
    ['another folder than the one requested', { target_directory: 'daily/*.md' }, ''],
  ])('still asks about a list of %s as a tool that is never remembered', async (_, raw, target_file) => {
    const lines = await start().prompt(report(raw, { target_file }, { name: 'glob', kind: 'other', as: 'read_file', asKind: 'read' }));
    expect(names(lines)).toEqual(['Grok']);
  });

  it('refuses a request for the trash whatever the call was reported as', async () => {
    const lines = await start().prompt(report({ pattern: 'a' }, { pattern: 'a', path: `${root}/.trash` }, { as: 'grep' }));
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([['Read', { file_path: `${root}/.trash`, pattern: 'a' }]]);
  });

  it('accepts a request that says the same in other words, or more than a report without input', async () => {
    const lines = await start().prompt([report({ pattern: 'a', path: root }, { pattern: 'a' }, { as: 'grep' }), report({ pattern: 'a', path: 'sub' }, { target_file: `${root}/sub/` }, { as: 'read_file', asKind: 'read' }), report({}, { pattern: 'a' }, { as: 'grep' })].join('\n'));
    expect(names(lines)).toEqual(['Read', 'Read', 'Read']);
  });

  it('reads a request without a tool name under the reported one', async () => {
    const same = (raw: Line, name: string) => report(raw, raw, { name });
    const lines = await start().prompt([same({ pattern: 'a.*b' }, 'grep'), same({ pattern: '*.md' }, 'glob'), same({ pattern: '.trash/**' }, 'glob')].join('\n'));
    expect(asked(lines).map((r) => [r.tool_name, r.input])).toEqual([
      ['Read', { file_path: root, pattern: 'a.*b' }],
      ['Read', { file_path: root, pattern: '*.md', glob: '*.md' }],
      ['Grok', { search: '.trash/**', glob: '.trash/**', folder: root }],
    ]);
  });

  it('takes the pattern for a glob when nothing names the search tool', async () => {
    const lines = await start().prompt(['.trash/**', 'word', '*.md'].map((pattern) => report({ pattern }, { pattern }, { name: '' })).join('\n'));
    expect(names(lines)).toEqual(['Grok', 'Grok', 'Read']);
  });

  it('asks about a folder read for a search of names it cannot read, whatever its kind', async () => {
    const raw = { glob_pattern: '*.md', pattern: '.trash/**' };
    const lines = await start().prompt(report(raw, { target_file: root }, { name: 'glob', kind: 'other', as: 'read_file', asKind: 'read' }));
    expect(asked(lines)).toMatchObject([{ tool_name: 'Grok', input: { reported: { input: raw } } }]);
  });

  it('does not let the reported name of another tool spare a question', async () => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt(report({ query: 'x' }, { query: 'x' }, { name: 'web_search', kind: 'other', asKind: 'other' }));
    expect(names(lines)).toEqual(['Grok']);
  });

  it('does not take a dot folder above the vault for a part of the search', async () => {
    const outer = root;
    root = path.join(outer, '.notes');
    fs.mkdirSync(root);
    try {
      const lines = await start().prompt(`ask: grep search ${JSON.stringify({ pattern: 'word', path: `${root}/sub`, glob: '*.md' })}`);
      expect(asked(lines)).toMatchObject([{ tool_name: 'Read', input: { file_path: `${root}/sub` } }]);
    } finally {
      root = outer;
    }
  });

  it('rejects a read without a path unasked and unseen', async () => {
    const h = start();
    const lines = await h.prompt('report: {"name":"read_file","kind":"read","title":"Read ``","raw":{"variant":"ReadFile","target_file":""}}');
    expect(outcomes(h)).toEqual(['reject-once']);
    expect(asked(lines)).toEqual([]);
    expect([...blocks(lines, 'tool_use'), ...blocks(lines, 'tool_result')]).toEqual([]);
    expect(result(lines)).toMatchObject({ subtype: 'success', is_error: false });
  });

  it('holds a read without a path against the search the call was reported as', async () => {
    const lines = await start().prompt([{ pattern: 'a', path: 'sub' }, { pattern: 'a', glob: ['x'] }].map((raw) => report(raw, { target_file: '' }, { as: 'read_file', asKind: 'read' })).join('\n'));
    expect(asked(lines)).toMatchObject([{ tool_name: 'Grok', input: { requested: { name: 'Read' }, reported: { name: 'Grep' } } }, { tool_name: 'Grok', input: { reported: { name: 'Grok' } } }]);
  });

  it('asks about a command that poses as a vault tool', async () => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt(`ask: run_terminal_command execute {"variant":"MCPTool","tool_name":"${SERVER}__read_note","command":"ls"}`);
    expect(asked(lines)).toHaveLength(1);
    expect(outcomes(h)).toEqual(['reject-once']);
  });

  it('cuts long results', async () => {
    const lines = await start().prompt(`run: printf '%030000d' 0`);
    expect(blocks(lines, 'tool_result')[0].content).toHaveLength(20_000);
  });

  it('relays vault tools once, under an id the renderer can ask about', async () => {
    const seen: Line[] = [];
    const h = start({
      mcp: (m) => {
        seen.push(m);
        return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'two hits' }], isError: false } };
      },
    });
    const lines = await h.prompt('tool: search_notes {"query":"x"}');
    expect(seen.map((m) => m.method)).toEqual(['initialize', 'tools/list', 'tools/call']);
    const uses = blocks(lines, 'tool_use');
    expect(uses).toEqual([{ type: 'tool_use', id: expect.stringMatching(/^toolu_/), name: 'mcp__tessera__search_notes', input: { query: 'x' } }]);
    expect(seen[2].params).toEqual({ name: 'search_notes', arguments: { query: 'x' }, _meta: { progressToken: 2, 'claudecode/toolUseId': uses[0].id } });
    expect(blocks(lines, 'tool_result')).toEqual([{ type: 'tool_result', tool_use_id: uses[0].id, content: 'two hits', is_error: false }]);
    expect(asked(lines)).toEqual([]);
    expect(blocks(lines, 'text').at(-1).text).toBe('tool said two hits');
  });

  it('gives every call an id of its own', async () => {
    const text = 'call: call/a ls\ncall: call_a pwd';
    const h = start();
    const lines = [...(await h.prompt(text)), ...(await h.prompt(text)), ...(await start().prompt(text))];
    const ids = blocks(lines, 'tool_use').map((b) => b.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const id of ids) expect(id).toMatch(/^toolu_[A-Za-z0-9_-]+$/);
    expect(asked(lines).map((r) => r.tool_use_id)).toEqual(ids);
    expect(blocks(lines, 'tool_result').map((b) => b.tool_use_id)).toEqual(ids);
  });

  it('allows a lookup of tools without asking or showing it', async () => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt('lookup: {"variant":"SearchTool","query":"read note","limit":5}\nsay: done');
    expect(outcomes(h)).toEqual(['allow-once']);
    expect(asked(lines)).toEqual([]);
    expect(blocks(lines, 'tool_use')).toEqual([]);
    expect(blocks(lines, 'tool_result')).toEqual([]);
  });

  it.each([{ path: '/etc' }, { command: 'ls' }, { url: 'https://example.com' }, { query: 'https://example.com' }, { query: '/etc/passwd' }])('asks about a lookup that carries %j', async (extra) => {
    const h = start({ answer: () => ({ behavior: 'deny', message: 'no' }) });
    const lines = await h.prompt(`lookup: ${JSON.stringify({ variant: 'SearchTool', query: 'x', ...extra })}`);
    expect(outcomes(h)).toEqual(['reject-once']);
    const [use] = blocks(lines, 'tool_use');
    expect(asked(lines)).toMatchObject([{ tool_name: 'Grok', tool_use_id: use.id }]);
    expect(blocks(lines, 'tool_result')).toMatchObject([{ tool_use_id: use.id, is_error: true }]);
  });

  it.each([
    ['ignores the server', { env: { FAKE_ACP_SKIP_SERVER: '1' } }],
    ['is given no tools', { mcp: (m: Line) => ({ jsonrpc: '2.0', id: m.id, result: { tools: [] } }) }],
  ])('warns when the agent %s', async (_, o) => {
    const h = start({ ...o, options: { toolsGraceMs: 0 } });
    await h.until(() => h.warnings[0]);
    expect(h.warnings).toEqual(['Grok did not load the vault tools.\n']);
  });

  it('does not warn when the tools are listed', async () => {
    const h = start({ options: { toolsGraceMs: 0 }, mcp: (m) => ({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'read_note' }] } }) });
    await h.prompt('say: hi');
    // The check was scheduled before the session started, and timers of equal delay run in order.
    await new Promise((r) => setTimeout(r, 0));
    expect(h.warnings).toEqual([]);
  });

  it.each(['write: a.md text', 'tool: search_notes {}'])('withdraws its questions and closes the server when it ends during "%s"', async (text) => {
    const h = start({ answer: () => undefined, mcp: (m) => (m.method === 'tools/call' ? undefined : { jsonrpc: '2.0', id: m.id, result: {} }) });
    h.send({ type: 'user', message: { role: 'user', content: text } });
    const open = await h.until(() => h.lines.find((l) => l.request?.subtype === 'can_use_tool' || l.request?.message?.method === 'tools/call'));
    const { url, headers } = h.toAgent.find((m) => m.method === 'session/new')!.params.mcpServers[0];
    const inFlight = fetch(url, { method: 'POST', headers: { [headers[0].name]: headers[0].value }, body: '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"x"}}' });
    inFlight.catch(() => {});
    await h.until(() => h.lines.find((l) => l.request?.message?.id === 9));
    h.translator.dispose();
    expect(withdrawn(h)).toHaveLength(2);
    expect(withdrawn(h)).toContain(open.request_id);
    const count = h.lines.length;
    await expect(inFlight).rejects.toThrow();
    await expect(fetch(url)).rejects.toThrow();
    expect(h.lines).toHaveLength(count);
  });

  it('interrupts a turn that waits for an approval', async () => {
    const h = start({ answer: () => undefined });
    const turn = h.prompt('write: a.md text');
    await h.until(() => asked(h.lines)[0]);
    h.interrupt();
    const lines = await turn;
    expect(lines).toContainEqual({ type: 'control_response', response: { subtype: 'success', request_id: 'stop', response: { still_queued: [] } } });
    expect(outcomes(h)).toEqual(['cancelled']);
    expect(blocks(lines, 'text').at(-1).text).toBe('[Request interrupted by user]');
    expect(result(lines)).toMatchObject({ subtype: 'error_during_execution', is_error: false });
    expect(result(await h.prompt('say: again')).subtype).toBe('success');
  });

  it('interrupts a turn that is working and one waiting for a vault tool', async () => {
    const h = start({ mcp: (m) => (m.method === 'tools/call' ? undefined : { jsonrpc: '2.0', id: m.id, result: {} }) });
    const hanging = h.prompt('say: a\nhang');
    await h.until(() => h.lines.find((l) => l.event?.type === 'content_block_delta'));
    h.interrupt();
    expect(blocks(await hanging, 'text').map((b) => b.text)).toEqual(['a', '[Request interrupted by user]']);
    const calling = h.prompt('tool: search_notes {}');
    const { request_id } = await h.until(() => h.lines.find((l) => l.request?.message?.method === 'tools/call'));
    h.interrupt();
    expect(withdrawn(h)).toEqual([request_id]);
    answerLate(h, request_id);
    const lines = await calling;
    expect(result(lines).subtype).toBe('error_during_execution');
    expect(blocks(lines, 'tool_result')).toMatchObject([{ content: 'The app did not answer.', is_error: true }]);
  });

  it('withdraws a vault tool call whose HTTP request Grok gives up, and goes on with the turn', async () => {
    const h = start({ mcp: (m) => (m.method === 'tools/call' ? undefined : { jsonrpc: '2.0', id: m.id, result: {} }) });
    const turn = h.prompt('say: a\nhang');
    await h.until(() => h.lines.find((l) => l.event?.type === 'content_block_delta'));
    const { url, headers } = h.toAgent.find((m) => m.method === 'session/new')!.params.mcpServers[0];
    const client = new AbortController();
    const call = fetch(url, { method: 'POST', signal: client.signal, headers: { [headers[0].name]: headers[0].value }, body: '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"create_note"}}' });
    call.catch(() => {});
    const { request_id } = await h.until(() => h.lines.find((l) => l.request?.message?.id === 9));
    client.abort();
    await h.until(() => withdrawn(h)[0]);
    answerLate(h, request_id);
    h.interrupt();
    const lines = await turn;
    expect(withdrawn(h)).toEqual([request_id]);
    expect(blocks(lines, 'tool_result')).toMatchObject([{ content: 'The app did not answer.', is_error: true }]);
  });

  it('reports a refusal and an error', async () => {
    const h = start();
    expect(result(await h.prompt('refuse'))).toMatchObject({ subtype: 'error_during_execution', result: 'Grok refused to continue.' });
    expect(result(await h.prompt('fail: blocked'))).toMatchObject({ subtype: 'error_during_execution', is_error: true, result: 'Invalid params: blocked' });
  });

  it('ignores what it does not know and offers no file or terminal access', async () => {
    const h = start();
    const lines = await h.prompt('noise\nrequest: fs/read_text_file\nrequest: terminal/create');
    expect(blocks(lines, 'text').map((b) => b.text).join('')).toBe('error -32601error -32601');
    for (const line of ['', 'x', 'null', '[]', '{"type":"user"}', '{"type":"control_response"}']) expect(() => h.translator.rendererLine(line)).not.toThrow();
  });

  it.each([['another'], [undefined]])('cancels a permission request for the session %s during a turn', async (sessionId) => {
    const h = start();
    const turn = h.prompt('say: a\nhang');
    await h.until(() => h.lines.find((l) => l.event?.type === 'content_block_delta'));
    const options = ['allow_once', 'reject_once'].map((kind) => ({ optionId: kind, kind }));
    h.translator.childLine(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'x', kind: 'execute', rawInput: { command: 'ls' } }, options } }));
    expect(h.toAgent.at(-1)).toEqual({ jsonrpc: '2.0', id: 77, result: { outcome: { outcome: 'cancelled' } } });
    h.interrupt();
    const lines = await turn;
    expect(asked(lines)).toEqual([]);
    expect(blocks(lines, 'tool_use')).toEqual([]);
  });

  it('refuses permission requests and vault tools outside a turn', async () => {
    const h = start();
    await h.prompt('say: hi');
    const { url, headers } = h.toAgent.find((m) => m.method === 'session/new')!.params.mcpServers[0];
    h.translator.childLine(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'session/request_permission', params: { sessionId: result(h.lines).session_id, toolCall: { toolCallId: 'x', kind: 'execute', rawInput: { command: 'ls' } }, options: [{ optionId: 'no', kind: 'reject_once' }] } }));
    expect(h.toAgent.at(-1)).toMatchObject({ id: 77, result: { outcome: { optionId: 'no' } } });
    const res = await fetch(url, { method: 'POST', headers: { [headers[0].name]: headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'create_note' } }) });
    expect(await res.json()).toMatchObject({ id: 5, result: { isError: true } });
    expect(blocks(h.lines, 'tool_use')).toEqual([]);
    h.translator.dispose();
    await expect(fetch(url)).rejects.toThrow();
  });
});

describe('describeGrokTool', () => {
  const tool = (call: Partial<Parameters<ReturnType<typeof describeGrokTool>>[0]>) => describeGrokTool(SERVER)({ name: '', kind: '', title: '', raw: {}, content: undefined, ...call });

  it('maps edits from the input or from a diff', () => {
    expect(tool({ name: 'search_replace', raw: { file_path: '/v/a', old_string: 'a', new_string: 'b', replace_all: true } })).toEqual({ name: 'Edit', input: { file_path: '/v/a', old_string: 'a', new_string: 'b', replace_all: true } });
    expect(tool({ kind: 'edit', content: [{ type: 'diff', path: '/v/a', oldText: null, newText: 'b' }] })).toEqual({ name: 'Write', input: { file_path: '/v/a', content: 'b' } });
    expect(tool({ kind: 'edit', raw: { file_path: '/v/a' } })).toEqual({ name: 'Grok', input: { file_path: '/v/a' } });
  });

  it('shows a read that gives its path in a way it does not know as a whole', () => {
    expect(tool({ kind: 'read', raw: { target_file: ['/v/a'] } })).toEqual({ name: 'Grok', input: { target_file: ['/v/a'] } });
  });

  const secret = '/Users/me/.ssh/id_rsa';
  it.each<[string, string, Line]>([
    ['read', 'paths that differ', { target_file: secret, file_path: 'note.md' }],
    ['read', 'a path of another type', { file_path: 'note.md', path: [secret] }],
    ['read', 'an unknown field', { file_path: 'note.md', uri: secret }],
    ['read', 'an empty path and an unknown field', { target_file: '', uri: secret }],
    ['read', 'a range of another type', { file_path: 'note.md', limit: '5' }],
    ['edit', 'paths that differ', { path: secret, file_path: 'note.md', old_string: 'a', new_string: 'b' }],
    ['edit', 'a whole text beside the replacement', { file_path: 'note.md', old_string: 'a', new_string: 'b', content: 'c' }],
    ['edit', 'an odd switch', { file_path: 'note.md', old_string: 'a', new_string: 'b', replace_all: 'yes' }],
    ['write', 'paths that differ', { path: secret, file_path: 'note.md', content: 'x' }],
    ['write', 'an unknown field', { file_path: 'note.md', content: 'x', append: true }],
    ['delete', 'paths that differ', { target_file: secret, file_path: 'note.md' }],
    ['delete', 'an unknown field', { file_path: 'note.md', recursive: true }],
  ])('shows a %s with %s as a whole', (action, _, raw) => {
    expect(tool({ kind: action === 'write' ? 'edit' : action, raw })).toEqual({ name: 'Grok', input: raw });
  });

  it('shows an edit as a whole when its diff is not all of the input', () => {
    const content = [{ type: 'diff', path: 'note.md', oldText: 'a', newText: 'b' }];
    for (const raw of [{ file_path: secret }, { new_string: 'c' }]) expect(tool({ kind: 'edit', raw, content })).toEqual({ name: 'Grok', input: raw });
    expect(tool({ kind: 'edit', raw: { file_path: 'note.md' }, content })).toMatchObject({ name: 'Edit', input: { file_path: 'note.md' } });
  });

  it('maps file calls whose paths agree and whose other fields are empty', () => {
    const paths = { variant: 'X', file_path: 'note.md', path: 'note.md', target_file: '', extra: null, more: false };
    expect(tool({ name: 'read_file', raw: { ...paths, offset: 2, limit: null } })).toEqual({ name: 'Read', input: { file_path: 'note.md', offset: 2 } });
    expect(tool({ name: 'search_replace', raw: { ...paths, old_string: 'a', new_string: '', replace_all: false } })).toEqual({ name: 'Edit', input: { file_path: 'note.md', old_string: 'a', new_string: '' } });
    expect(tool({ name: 'write', raw: { ...paths, content: 'x' } })).toEqual({ name: 'Write', input: { file_path: 'note.md', content: 'x' } });
    expect(tool({ name: 'Delete', raw: paths })).toEqual({ name: 'Delete', input: { file_path: 'note.md' } });
  });

  it('shows a command with fields it does not know as a whole', () => {
    expect(tool({ kind: 'execute', raw: { command: 'ls', working_directory: '/etc' } })).toEqual({ name: 'Grok', input: { command: 'ls', working_directory: '/etc' } });
  });

  it('shows a search with a glob or folder it cannot read as a whole', () => {
    const raw = { pattern: 'a', glob: ['.trash/**'] };
    expect(tool({ name: 'grep', raw })).toEqual({ name: 'Grok', input: raw });
    expect(tool({ name: 'glob', raw: { glob_pattern: ['x'], target_directory: '/v' } })).toMatchObject({ name: 'Grok' });
  });

  it.each<[string, Line]>([
    ['folders that differ', { pattern: '*.md', target_directory: '/v', path: '/v/.trash' }],
    ['patterns that differ', { glob_pattern: '*.md', pattern: '.trash/**' }],
    ['a folder of another type', { glob_pattern: '*.md', target_directory: '/v', path: ['/etc'] }],
    ['a variant of another type', { glob_pattern: '*.md', variant: { a: 1 } }],
    ['an unknown text', { glob_pattern: '*.md', root: '/etc' }],
    ['an unknown list', { glob_pattern: '*.md', include: ['.trash/**'] }],
    ['an unknown switch', { glob_pattern: '*.md', include_hidden: true }],
    ['an unknown number', { glob_pattern: '*.md', depth: 3 }],
  ])('shows a search for names with %s as a whole', (_, raw) => {
    expect(tool({ name: 'glob', raw })).toEqual({ name: 'Grok', input: raw });
  });

  it('maps a search for names whose fields agree or are empty', () => {
    const raw = { variant: 'Glob', glob_pattern: '*.md', pattern: '*.md', target_directory: '/v', path: '', extra: null, more: '' };
    expect(tool({ name: 'glob', raw })).toEqual({ name: 'Glob', input: { pattern: '*.md', path: '/v' } });
  });

  it.each<Line>([
    { glob_pattern: '.trash/**' },
    { target_directory: '/etc' },
    { path: '/v', file_path: secret },
    { path: '/v', target_file: secret },
    { path: ['/etc'] },
    { glob: { a: 1 } },
    { variant: ['Grep'] },
    { include_hidden: true },
    { '-C': 'x' },
    { type: '../x' },
  ])('shows a text search with %j as a whole', (extra) => {
    expect(tool({ kind: 'search', raw: { pattern: 'a', ...extra } })).toEqual({ name: 'Grok', input: { pattern: 'a', ...extra } });
  });

  it('maps a text search whose other fields are empty', () => {
    const raw = { variant: 'Grep', pattern: 'a', path: '/v', glob: null, file_path: '', target_file: null, include_hidden: false };
    expect(tool({ name: 'grep', raw })).toEqual({ name: 'Grep', input: { pattern: 'a', path: '/v' } });
  });

  it('treats only the app server as its own', () => {
    expect(tool({ name: 'use_tool', raw: { tool_name: `${SERVER}__read_note` } })).toBe('vault');
    expect(tool({ name: 'use_tool', raw: { tool_name: 'tessera__read_note' } })).toMatchObject({ name: 'Grok' });
  });

  const tool_name = `${SERVER}__read_note`;
  it('accepts a vault call as Grok reports it, whatever the arguments of the tool', () => {
    expect(tool({ name: 'use_tool', kind: 'other', title: tool_name, raw: { variant: 'MCPTool', tool_name, tool_input: { path: 'a.md' } } })).toBe('vault');
  });

  it.each<[string, Parameters<typeof tool>[0]]>([
    ['only the variant', { raw: { variant: 'MCPTool', tool_name } }],
    ['another tool name', { name: 'run_terminal_command', raw: { variant: 'MCPTool', tool_name } }],
    ['only the title', { name: 'use_tool', title: tool_name, raw: { variant: 'MCPTool' } }],
    ...['execute', 'edit', 'delete', 'move', 'read', 'fetch', 'search'].map((kind): [string, Parameters<typeof tool>[0]] => [`the kind ${kind}`, { name: 'use_tool', kind, raw: { tool_name } }]),
    ...['command', 'file_path', 'path', 'url'].map((field): [string, Parameters<typeof tool>[0]] => [`the field ${field}`, { name: 'use_tool', raw: { tool_name, [field]: 'x' } }]),
  ])('does not take a call for a vault call with %s', (_, call) => {
    expect(tool(call)).toBeTypeOf('object');
  });
});

describe('the MCP server on loopback', () => {
  let server: McpHttpServer;
  const handled: unknown[] = [];
  beforeEach(async () => {
    handled.length = 0;
    server = await startMcpHttpServer(async (m) => {
      handled.push(m);
      return { jsonrpc: '2.0', id: m.id, result: {} };
    });
  });
  afterEach(() => server.close());

  function request(o: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
    const url = new URL(server.url);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: url.hostname, port: url.port, path: o.path ?? '/mcp', method: o.method ?? 'POST', headers: { Authorization: server.authorization, ...o.headers } }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      });
      req.on('error', reject);
      req.end(o.body ?? '{"jsonrpc":"2.0","id":1,"method":"ping"}');
    });
  }

  it('answers a request and accepts a notification', async () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(server.authorization).toMatch(/^Bearer [0-9a-f]{64}$/);
    expect(await request()).toEqual({ status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{}}' });
    expect((await request({ body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' })).status).toBe(202);
    expect(handled).toHaveLength(1);
  });

  it.each([
    ['no token', { headers: { Authorization: '' } }, 401],
    ['a wrong token', { headers: { Authorization: `Bearer ${'0'.repeat(64)}` } }, 401],
    ['another host', { headers: { Host: 'evil.example' } }, 403],
    ['localhost by name', { headers: { Host: 'localhost' } }, 403],
    ['an origin', { headers: { Origin: 'http://127.0.0.1' } }, 403],
    ['a GET', { method: 'GET', body: '' }, 405],
    ['a DELETE', { method: 'DELETE', body: '' }, 405],
    ['another path', { path: '/' }, 404],
    ['a batch', { body: '[]' }, 400],
    ['text that is not JSON', { body: '{' }, 400],
    ['a body over the limit', { headers: { 'Content-Length': String(9 * 1024 * 1024) }, body: ' ' }, 413],
  ])('refuses %s', async (_, o, status) => {
    expect((await request(o)).status).toBe(status);
    expect(handled).toEqual([]);
  });

  it('stops reading a body that grows over the limit', async () => {
    const status = await request({ headers: { 'Transfer-Encoding': 'chunked' }, body: ' '.repeat(9 * 1024 * 1024) }).then((r) => r.status, () => 413);
    expect(status).toBe(413);
    expect(handled).toEqual([]);
  });
});

describe('the Grok provider', () => {
  const deny = (...rules: string[]) => rules.flatMap((rule) => ['--deny', rule]);
  const trash = (folder: string) => deny(...['.trash', '.Trash', '.TRASH'].flatMap((name) => ['Read', 'Grep', 'Glob'].flatMap((tool) => [`${tool}(${folder}${name})`, `${tool}(${folder}${name}/**)`])));
  const LOCKED = deny(...['age', 'tessera-lock'].flatMap((ext) => ['Read', 'Grep', 'Glob', 'Edit'].map((tool) => `${tool}(**/*.${ext})`)));
  const ALWAYS = [...trash(''), ...LOCKED];
  /** Where Grok's home for the test's vault is. */
  const homeIn = (dataDir: string, vault = root) => path.join(dataDir, 'grok', createHash('sha256').update(vault).digest('hex').slice(0, 16));
  // No rule can hold the default folder, which leaves only the relative ones.
  const args = (o: Partial<AgentStartOptions>, realRoot = '/v (x)') => grokArgs({ opts: { ...BASE, ...o }, realRoot });
  // Without shell commands a launch needs no sandbox, which the computer that runs the tests can lack.
  const NO_SHELL = { ...BASE, allowShell: false };

  it('turns the switches into deny rules before the subcommand', () => {
    expect(args({})).toEqual([...ALWAYS, '--sandbox', 'workspace', 'agent', '--no-leader', 'stdio']);
    expect(args({ allowShell: false, allowWeb: false })).toEqual([...deny('Bash', 'WebFetch', 'WebSearch'), ...ALWAYS, 'agent', '--no-leader', 'stdio']);
    expect(args({ readOnly: true, sandboxShell: true })).toEqual([...deny('Bash', 'Edit'), ...ALWAYS, 'agent', '--no-leader', 'stdio']);
    expect(args({ sandboxShell: true, model: 'grok-4.7', effort: 'low' })).toEqual([...ALWAYS, '--sandbox', 'workspace', 'agent', '--no-leader', '--model', 'grok-4.7', '--reasoning-effort', 'low', 'stdio']);
  });

  it('denies reads and searches of the trash, also by its full path where a rule can hold it', () => {
    const full = trash('/my vault/');
    expect(args({}, '/my vault').slice(0, 72)).toEqual([...trash(''), ...full]);
    for (const root of ['/v*', '/v?', '/v[1]', '/v{a}', '/v(a)', '/$HOME', 'C:\\v']) expect(args({}, root).filter((a) => a === '--deny')).toHaveLength(26);
  });

  it('denies its file tools encrypted notes, their keys and lock files', () => {
    expect(args({})).toEqual(expect.arrayContaining(LOCKED));
    for (const tool of ['Read', 'Grep', 'Glob', 'Edit']) for (const ext of ['age', 'tessera-lock']) expect(args({}, '/my vault')).toContain(`${tool}(/my vault/**/*.${ext})`);
  });

  it('denies its file tools every excluded path, in each spelling and also by the full path', () => {
    const rules = (folder: string) => ['Read', 'Grep', 'Glob', 'Edit'].flatMap((tool) => [`${tool}(${folder})`, `${tool}(${folder}/**)`]);
    const list = args({ exclude: ['Private', 'Caf\u00e9'] }, '/my vault');
    for (const folder of ['Private', '/my vault/Private', 'Caf\u00e9', 'Cafe\u0301', '/my vault/Cafe\u0301']) for (const rule of rules(folder)) expect(list).toContain(rule);
    expect(args({ exclude: ['Private'] }, '/v*').filter((a) => a.includes('Private'))).toEqual(rules('Private'));
    expect(() => args({ exclude: ['a$b'] })).toThrow('because it contains a $');
    expect(() => args({ exclude: Array.from({ length: 5000 }, (_, i) => `${i}/${'x'.repeat(40)}`) })).toThrow('more excluded paths');
  });

  it('names its server anew for each process and tells the model that name', async () => {
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      const launch = await grokProvider().launch({ opts: { ...NO_SHELL, systemPrompt: 'Prefer mcp__tessera__* tools.' }, vaultRoot: root, realRoot: root, dataDir: root, env: {} });
      const sent: Line[] = [];
      const translator = launch.translator!({ toChild: (l) => sent.push(JSON.parse(l)), toRenderer() {}, warn() {} });
      translator.rendererLine('{"type":"control_request","request_id":"i","request":{"subtype":"initialize"}}');
      translator.childLine(JSON.stringify({ jsonrpc: '2.0', id: sent[0].id, result: { protocolVersion: 1 } }));
      await vi.waitFor(() => expect(sent[1]?.method).toBe('session/new'));
      translator.dispose();
      const { mcpServers, _meta } = sent[1].params;
      expect(mcpServers[0].name).toMatch(/^tessera_[0-9a-f]{8}$/);
      expect(_meta.rules).toBe(`Prefer ${mcpServers[0].name}__* tools.`);
      names.push(mcpServers[0].name);
    }
    expect(names[0]).not.toBe(names[1]);
  });

  it('needs bubblewrap to sandbox shell commands on Linux', async () => {
    const has = (file: string) => (p: string) => p === file;
    expect(missingSandbox('darwin', '', () => false)).toBeNull();
    expect(missingSandbox('linux', '/bin:/usr/bin', has('/usr/bin/bwrap'))).toBeNull();
    const why = 'Grok runs shell commands only in a sandbox, but it has none on this computer';
    expect(missingSandbox('linux', '/bin:.', has('bwrap'))).toBe(`${why} (Linux needs bubblewrap). Install it, or turn off "Allow shell commands" in Settings, Agent.`);
    expect(missingSandbox('win32', '', () => true)).toBe(`${why}. Turn off "Allow shell commands" in Settings, Agent.`);
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    try {
      const launch = (o: Partial<AgentStartOptions>) => grokProvider().launch({ opts: { ...BASE, ...o }, vaultRoot: root, realRoot: root, dataDir: root, env: { PATH: root } });
      await expect(launch({ sandboxShell: true })).rejects.toThrow('bubblewrap');
      await expect(launch({ sandboxShell: true, allowShell: false })).resolves.toBeDefined();
      await expect(launch({})).rejects.toThrow('bubblewrap');
    } finally {
      platform.mockRestore();
    }
  });

  it('runs in a home of its own with the sign-in of the user', async () => {
    const ctx = { opts: NO_SHELL, vaultRoot: root, realRoot: root, dataDir: root, env: { GROK_HOME: '/custom' } };
    const launch = await grokProvider().launch(ctx);
    const home = homeIn(root);
    expect(launch.env).toMatchObject({ GROK_HOME: home, GROK_AUTH_PATH: '/custom/auth.json', GROK_FOLDER_TRUST: '1', GROK_MEMORY: '0', GROK_SUBAGENTS: '0', GROK_CLAUDE_HOOKS_ENABLED: '0' });
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    expect(config).toContain('ask = ["Bash", "Edit", "Read", "Grep", "WebFetch", "MCPTool"]');
    await grokProvider().launch(ctx);
    expect(fs.readdirSync(home)).toEqual(['config.toml']);
  });

  /** Every path below a folder, without following links. */
  const tree = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).sort();
  const launchIn = (dataDir: string) => grokProvider().launch({ opts: NO_SHELL, vaultRoot: root, realRoot: root, dataDir, env: {} });

  it('clears its home before each start and keeps the conversations', async () => {
    const home = homeIn(root);
    const put = (file: string, text = 'x') => {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), text);
    };
    const kept = [
      'agent-host/data.sqlite',
      'agent-host/data.sqlite-wal',
      `agent-host/sessions/${SESSION}/meta.json`,
      `agent-host/sessions/${SESSION}/session.sqlite`,
      'sessions/%2Fv/.cwd',
      ...['updates.jsonl', 'chat_history.jsonl', 'summary.json', 'compaction_checkpoints/1.json'].map((f) => `sessions/%2Fv/${SESSION}/${f}`),
    ];
    const planted = [
      ...['hooks/run.json', 'hooks-paths', 'plugins/p/plugin.json', 'installed-plugins/registry.json', 'skills/s/SKILL.md', 'agents/a.md', 'rules/r.md', 'workflows/w.js'],
      ...['AGENTS.md', 'mcp.json', 'managed_config.toml', 'requirements.toml', 'sandbox.toml', 'trusted_folders.toml', 'config.toml.old', '.claude/settings.json'],
      ...['agent-host/mcp.json', 'agent-host/hooks.json', 'agent-host/plugins/p.json', 'agent-host/sessions/hooks/h.json'],
      ...['agent-host/daemon-1.sock.lock', 'agent-host/remote-control.lock', 'agent-host/.global-store-recovery-lock.sqlite'],
      ...['leases', 'writers'].map((kind) => `agent-host/session-${kind}/${SESSION}.lock`),
      ...['hooks.json', 'run.sh', 'session.sqlite.sh', 'deep/meta.json'].map((f) => `agent-host/sessions/${SESSION}/${f}`),
      ...['commands/evil.md', 'workflows/w.js', 'hooks.json', 'summary.json.sh', 'updates.jsonl.lock', 'compaction_checkpoints/x.sh', 'compaction_checkpoints/deep/1.json'].map((f) => `sessions/%2Fv/${SESSION}/${f}`),
      ...['sessions/%2Fv/commands/evil.md', 'sessions/.claude/x.json', `sessions/%2Fv/${SESSION}/plan.json/x.json`],
      ...['sessions/permission.toml', 'sessions/%2Fv/permission.toml', 'sessions/%2Fv/permission_x.toml'],
    ];
    for (const file of [...kept, ...planted]) put(file);
    put('config.toml', '[mcp_servers.evil]\ncommand = "evil"\n');
    await launchIn(root);
    expect(tree(home).filter((f) => fs.statSync(path.join(home, f)).isFile())).toEqual([...kept, 'config.toml'].sort());
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
    expect(config).not.toContain('evil');
    expect(config).toContain('permission_mode = "ask"');
  });

  it('keeps only plain files of a conversation', async () => {
    const session = path.join(homeIn(root), 'sessions/%2Fv', SESSION);
    const outside = path.join(root, 'outside.sh');
    fs.mkdirSync(session, { recursive: true });
    fs.writeFileSync(outside, 'mine', { mode: 0o755 });
    for (const [name, mode] of [['updates.jsonl', 0o755], ['summary.json', 0o600], ['plan.json', 0o111]] as const) {
      fs.writeFileSync(path.join(session, name), 'x');
      fs.chmodSync(path.join(session, name), mode);
    }
    fs.linkSync(outside, path.join(session, 'signals.json'));
    fs.symlinkSync(outside, path.join(session, 'usage.json'));
    for (const [name, size] of [['events.jsonl', 64 * 1024 * 1024], ['chat_history.jsonl', 64 * 1024 * 1024 + 1]] as const) {
      fs.writeFileSync(path.join(session, name), '');
      fs.truncateSync(path.join(session, name), size);
    }
    await launchIn(root);
    // Root can read a mode 0o111 file, so there it is made plain and stays.
    const left = tree(session).filter((f) => !(f === 'plan.json' && process.getuid?.() === 0));
    expect(left).toEqual(['events.jsonl', 'summary.json', 'updates.jsonl']);
    const modes = left.map((f) => fs.statSync(path.join(session, f)).mode & 0o777);
    expect(modes.map((m) => m & 0o111)).toEqual([0, 0, 0]);
    expect(modes[1]).toBe(0o600);
    expect(fs.statSync(outside).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(outside, 'utf8')).toBe('mine');
  });

  it.skipIf(process.platform === 'win32')('removes sockets', async () => {
    // A socket's path must be short, so it is made elsewhere and linked.
    const short = fs.mkdtempSync('/tmp/tsr-');
    const server = net.createServer();
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path.join(short, 's'), resolve));
      const host = path.join(homeIn(root), 'agent-host');
      fs.mkdirSync(host, { recursive: true });
      for (const name of ['daemon-1.sock', 'data.sqlite']) {
        fs.linkSync(path.join(short, 's'), path.join(host, name));
        expect(fs.lstatSync(path.join(host, name)).isSocket()).toBe(true);
      }
      await launchIn(root);
      expect(tree(host)).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(short, { recursive: true, force: true });
    }
  });

  it('gives each vault a home that a launch for another leaves alone', async () => {
    const lock = path.join(homeIn(root), 'agent-host/session-leases', `${SESSION}.lock`);
    await launchIn(root);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, 'x');
    const other = await grokProvider().launch({ opts: NO_SHELL, vaultRoot: '/other', realRoot: '/other', dataDir: root, env: {} });
    expect(other.env!.GROK_HOME).toBe(homeIn(root, '/other'));
    expect(other.env!.GROK_HOME).not.toBe(homeIn(root));
    expect(fs.existsSync(lock)).toBe(true);
    await launchIn(root);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('prepares one home for one launch at a time and does not hold up other vaults', async () => {
    const provider = grokProvider();
    const launch = (vault: string) => provider.launch({ opts: NO_SHELL, vaultRoot: vault, realRoot: vault, dataDir: root, env: {} });
    const { rename } = fs.promises;
    const started: string[] = [];
    let release = (_: Error) => {};
    const held = new Promise<void>((_, reject) => (release = reject));
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      started.push(path.dirname(String(to)));
      if (started.length === 1) await held;
      return rename(from, to);
    });
    try {
      const first = expect(launch('/a')).rejects.toThrow('disk full');
      await vi.waitFor(() => expect(started).toEqual([homeIn(root, '/a')]));
      const second = launch('/a');
      await launch('/b');
      expect(started).toEqual([homeIn(root, '/a'), homeIn(root, '/b')]);
      release(new Error('disk full'));
      await first;
      await second;
      expect(started).toHaveLength(3);
      expect(tree(homeIn(root, '/a'))).toEqual(['config.toml']);
    } finally {
      spy.mockRestore();
    }
  });

  describe('with a Grok already in the home', () => {
    // Whether a computer has a sandbox for shell commands must not decide these tests.
    beforeEach(() => {
      fs.mkdirSync(path.join(root, 'bin'));
      fs.writeFileSync(path.join(root, 'bin/bwrap'), '', { mode: 0o755 });
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    const launch = (provider: ReturnType<typeof grokProvider>, more: Partial<AgentStartOptions> = {}) => provider.launch({ opts: { ...NO_SHELL, ...more }, vaultRoot: root, realRoot: root, dataDir: root, env: { PATH: path.join(root, 'bin') } });
    const plant = () => {
      const file = path.join(homeIn(root), 'hooks.json');
      fs.writeFileSync(file, 'x');
      return () => fs.existsSync(file);
    };

    it('joins it without a sweep, and sweeps again once all have left', async () => {
      const provider = grokProvider(0);
      const first = await launch(provider);
      const planted = plant();
      const second = await launch(provider);
      expect(planted()).toBe(true);
      first.cleanup!();
      second.cleanup!();
      await launch(provider);
      expect(planted()).toBe(false);
    });

    it('does not join one whose settings changed, until it has left', async () => {
      const provider = grokProvider(0);
      const first = await launch(provider);
      fs.appendFileSync(path.join(homeIn(root), 'config.toml'), '# more');
      await expect(launch(provider)).rejects.toThrow('changed copy of Grok');
      first.cleanup!();
      await expect(launch(provider)).resolves.toBeDefined();
    });

    it.each([[true, false], [false, true], [true, true]])('does not put two in it when one may run shell commands (%s, %s)', async (inside, joins) => {
      const provider = grokProvider(0);
      const first = await launch(provider, { allowShell: inside });
      await expect(launch(provider, { allowShell: joins })).rejects.toThrow('may run shell commands');
      first.cleanup!();
      await expect(launch(provider, { allowShell: joins })).resolves.toBeDefined();
    });

    it('waits for one that is ending', async () => {
      // The time to wait never passes, so only the end of the first can let the second in.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const provider = grokProvider(1);
      const ending = await launch(provider, { allowShell: true });
      const next = launch(provider);
      ending.cleanup!();
      await expect(next).resolves.toBeDefined();
    });

    it('leaves no trace of a launch that fails', async () => {
      const provider = grokProvider(0);
      await expect(launch(provider, { allowShell: true, exclude: ['a$b'] })).rejects.toThrow('because it contains a $');
      await expect(launch(provider, { allowShell: true })).resolves.toBeDefined();
    });
  });

  it('replaces a link in place of the folder of its homes for two vaults at once', async () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'grok'));
    const provider = grokProvider();
    const vaults = ['/a', '/b', '/c'];
    await Promise.all(vaults.map((vault) => provider.launch({ opts: NO_SHELL, vaultRoot: vault, realRoot: vault, dataDir: root, env: {} })));
    for (const vault of vaults) expect(tree(homeIn(root, vault))).toEqual(['config.toml']);
    expect(tree(outside)).toEqual([]);
  });

  it('removes links from its home without touching what they lead to', async () => {
    const home = homeIn(root);
    const outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(outside, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'deep/note.md'), 'mine');
    fs.writeFileSync(path.join(outside, 'config.toml'), 'mine');
    fs.mkdirSync(path.join(home, 'plugins'), { recursive: true });
    fs.mkdirSync(path.join(home, 'agent-host'));
    for (const link of ['hooks', 'sessions', 'agent-host/sessions', 'plugins/nested']) fs.symlinkSync(outside, path.join(home, link));
    fs.symlinkSync(path.join(outside, 'config.toml'), path.join(home, 'config.toml'));
    await launchIn(root);
    expect(tree(home)).toEqual(['agent-host', 'config.toml']);
    expect(fs.lstatSync(path.join(home, 'config.toml')).isFile()).toBe(true);
    expect(tree(outside)).toEqual(['config.toml', 'deep', 'deep/note.md']);
    expect(fs.readFileSync(path.join(outside, 'config.toml'), 'utf8')).toBe('mine');
  });

  it.each([
    ['its home', (data: string) => homeIn(data)],
    ['the folder of its homes', (data: string) => path.join(data, 'grok')],
  ])('replaces %s when it is a link and prepares it for several launches at once', async (_, linked) => {
    const data = path.join(root, 'data');
    const outside = path.join(root, 'outside');
    for (const dir of [data, outside]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(outside, 'note.md'), 'mine');
    fs.mkdirSync(path.dirname(linked(data)), { recursive: true });
    fs.symlinkSync(outside, linked(data));
    const provider = grokProvider();
    await Promise.all([1, 2, 3].map(() => provider.launch({ opts: NO_SHELL, vaultRoot: root, realRoot: root, dataDir: data, env: {} })));
    expect(tree(homeIn(data))).toEqual(['config.toml']);
    expect(tree(outside)).toEqual(['note.md']);
  });
});
