#!/usr/bin/env node
// A stand-in for an Agent Client Protocol agent over stdio, in the shapes of `grok agent stdio`.
//
// Each line of a prompt's text is one directive, run in order:
//   say: <text>              stream the text in chunks, after a thought
//   write: <path> <text>     ask permission, then write the file
//   run: <command>           ask permission, then run it with sh
//   grep: <pattern> [<glob>]  ask permission to read the folder, then report one match
//   lategrep: <pattern> <glob>  the same, with a first report that lacks the glob
//   oddgrep: <pattern>       the same, with a list where the glob belongs
//   delete: <path>           ask permission, then delete the file
//   fetch: <url>             ask permission without ever naming the URL in `rawInput` of the updates
//   odd: <json>              ask permission for a tool of an unknown kind with this input
//   ask: <tool> <kind> <json>  ask permission for this tool, ACP kind and input
//   report: <json>           report the call `{name, kind, raw}` and ask permission with the fields in `ask` instead
//   call: <id> <command>     ask permission to run the command under this tool call id, without running it
//   lookup: <json>           ask permission for `search_tool` with this input
//   tool: <name> <json>      call a tool of the client's MCP server over HTTP
//   request: <method>        send the client a request and say the code of the error it answers with
//   noise                    send lines and notifications that a client has to ignore
//   refuse                   end the turn with the stop reason `refusal`
//   fail: <message>          answer the prompt with an error
//   hang                     wait until the turn is cancelled
//
// As Grok does, a rejected permission ends the turn with the stop reason `cancelled`.
// FAKE_ACP_SESSION is the id of the one session that can be resumed.
// FAKE_ACP_START_FAILURES is how many attempts to start a session fail first.
// FAKE_ACP_SKIP_SERVER makes it ignore the MCP server, as Grok does when the folder's config defines one of the same name.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
let session = '';
let cwd = '';
let server = null;
let mode = 'default';
let calls = 0;
let startFailures = Number(process.env.FAKE_ACP_START_FAILURES ?? 0);
let requests = 0;
let cancelled = false;
let onCancel = () => {};
const waiting = new Map();

class Stop extends Error {}

const update = (u) => send({ method: 'session/update', params: { sessionId: session, update: u } });
const request = (method, params) =>
  new Promise((resolve) => {
    const id = `req-${++requests}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

async function rpc(message) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) };
  const res = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }) });
  return res.status === 200 ? res.json() : null;
}

async function connectServer() {
  await rpc({ id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake', version: '1' } } });
  await rpc({ method: 'notifications/initialized' });
  await rpc({ id: 1, method: 'tools/list', params: {} });
}

/** Reports a call, asks for it unless `request` is null, and returns the function that reports its end. */
async function useTool({ id, name, kind, title, raw, first = raw, second = first, ask = {} }) {
  const n = calls++;
  const toolCallId = id ?? `call-${n}\nfc_${n}`;
  const _meta = { 'x.ai/tool': { version: 1, name, namespace: 'grok_build' } };
  update({ sessionUpdate: 'tool_call', toolCallId, title: name, ...(first ? { rawInput: first } : {}), _meta });
  update({ sessionUpdate: 'tool_call_update', toolCallId, kind, title, ...(second ? { rawInput: second } : {}), _meta });
  const end = (status, text, rawOutput) =>
    update({ sessionUpdate: 'tool_call_update', toolCallId, kind, status, title, ...(text === null ? {} : { content: [{ type: 'content', content: { type: 'text', text } }] }), rawOutput });
  if (!ask) return end;
  const reply = await request('session/request_permission', {
    sessionId: session,
    toolCall: { toolCallId, kind, title, rawInput: raw, _meta, ...ask },
    options: [
      { optionId: 'always-allow', name: 'always allow', kind: 'allow_always' },
      { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'reject once', kind: 'reject_once' },
      { optionId: 'reject-always', name: 'reject always', kind: 'reject_always' },
    ],
  });
  const { outcome, optionId } = reply.result.outcome;
  if (outcome === 'selected' && optionId === 'allow-once') return end;
  end('failed', `User rejected the execution for tool \`${name}\` (${optionId ?? outcome})`);
  throw new Stop();
}

const directives = {
  async say(text) {
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
    const size = Math.max(1, Math.ceil(text.length / 3));
    for (let i = 0; i < text.length; i += size) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(i, i + size) } });
  },
  async write(rest) {
    const [name, ...words] = rest.split(' ');
    const raw = { variant: 'Write', file_path: path.join(cwd, name), content: words.join(' ') };
    const end = await useTool({ name: 'write', kind: 'edit', title: `Write \`${name}\``, raw });
    fs.writeFileSync(raw.file_path, raw.content);
    end('completed', null, { type: 'SearchReplace', EditsApplied: { tool_output_for_prompt: `The file ${name} has been created.` } });
  },
  async run(command) {
    const end = await useTool({ name: 'run_terminal_command', kind: 'execute', title: `Execute \`${command}\``, raw: { variant: 'Bash', command, description: 'A command', is_background: false } });
    const { stdout, status } = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8' });
    end('completed', stdout, { type: 'Bash', exit_code: status });
  },
  async grep(rest, late = false, globs = undefined) {
    const [pattern, glob] = rest.split(' ');
    const plain = { variant: 'Grep', pattern, path: cwd };
    const raw = globs || glob ? { ...plain, glob: globs ?? glob } : plain;
    const read = { name: 'read_file', kind: 'read', rawInput: { variant: 'ReadFile', target_file: cwd } };
    const end = await useTool({ name: 'grep', kind: 'search', title: pattern, raw, first: late ? plain : raw, second: raw, ask: { kind: 'read', rawInput: read.rawInput, _meta: { 'x.ai/tool': { name: 'read_file' } } } });
    end('completed', null, { type: 'GrepSearch', file_matches: [{ path: 'Note.md', matches: [{ line_number: 3, content: pattern }] }] });
  },
  oddgrep: (rest) => directives.grep(rest, false, ['.trash/**']),
  lategrep: (rest) => directives.grep(rest, true),
  async delete(name) {
    const file = path.join(cwd, name);
    // The request names the tool only by its kind, and the path under another key.
    const end = await useTool({ name: 'Delete', kind: 'delete', title: file, raw: { file_path: file }, first: { path: file }, ask: { _meta: {} } });
    fs.rmSync(file);
    end('completed', 'Deleted');
  },
  async fetch(url) {
    const end = await useTool({ name: 'web_fetch', kind: 'fetch', title: url, raw: { variant: 'WebFetch', url }, first: null, ask: { title: `Fetch: ${url}` } });
    end('completed', 'Page');
  },
  async odd(json) {
    const end = await useTool({ name: 'image_gen', kind: 'other', title: 'Generate image', raw: JSON.parse(json) });
    end('completed', 'Done');
  },
  async ask(rest) {
    const [, name, kind, json] = /^(\S+) (\S+) (.*)$/.exec(rest);
    (await useTool({ name, kind, title: name, raw: JSON.parse(json) }))('completed', 'Done');
  },
  async report(json) {
    const call = JSON.parse(json);
    (await useTool({ title: call.name, ...call }))('completed', 'Done');
  },
  async call(rest) {
    const [id, ...words] = rest.split(' ');
    const command = words.join(' ');
    (await useTool({ id, name: 'run_terminal_command', kind: 'execute', title: `Execute \`${command}\``, raw: { variant: 'Bash', command } }))('completed', 'Ran');
  },
  async lookup(json) {
    (await useTool({ name: 'search_tool', kind: 'other', title: 'Search tools', raw: JSON.parse(json) }))('completed', 'Found');
  },
  async tool(rest) {
    const space = rest.indexOf(' ');
    const [name, input] = [rest.slice(0, space), JSON.parse(rest.slice(space + 1))];
    (await useTool({ name: 'search_tool', kind: 'other', title: 'Search tools', raw: { variant: 'SearchTool', query: name }, ask: null }))('completed', null, {});
    const end = await useTool({ name: 'use_tool', kind: 'other', title: `${server.name}__${name}`, raw: { variant: 'MCPTool', tool_name: `${server.name}__${name}`, tool_input: input } });
    const reply = await rpc({ id: 100 + calls, method: 'tools/call', params: { name, arguments: input, _meta: { progressToken: 2 } } });
    if (cancelled) throw new Stop();
    const text = reply.error?.message ?? reply.result.content.map((c) => c.text).join('');
    end(reply.error || reply.result.isError ? 'failed' : 'completed', null, { type: 'MCP', output: { OkayOutput: text } });
    await directives.say(`tool said ${text}`);
  },
  async request(method) {
    const reply = await request(method, { sessionId: session });
    await directives.say(`error ${reply.error?.code}`);
  },
  async noise() {
    process.stdout.write('not json\n[]\n\n');
    send({ method: '_x.ai/announcements/update', params: null });
    send({ method: 'session/update', params: { sessionId: 'another', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not mine' } } } });
    update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
    update(null);
    send({ id: 999, result: {} });
  },
  hang: () => new Promise((_, reject) => (onCancel = () => reject(new Stop()))),
};

async function prompt(id, text) {
  cancelled = false;
  let stopReason = 'end_turn';
  try {
    for (const line of text.split('\n')) {
      if (cancelled) throw new Stop();
      const [, name, rest = ''] = /^([a-z]+)(?::\s?(.*))?$/.exec(line) ?? [];
      if (name === 'fail') return send({ id, error: { code: -32602, message: 'Invalid params', data: { message: rest } } });
      if (name === 'refuse') stopReason = 'refusal';
      else if (name === 'mode') await directives.say(mode);
      else await directives[name](rest);
    }
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    stopReason = 'cancelled';
  }
  const usage = { inputTokens: 1000, outputTokens: 50, cachedReadTokens: 800, cacheCreationTokens: 0 };
  send({ id, result: { stopReason, _meta: { sessionId: session, totalTokens: 1234, usage } } });
}

const MODELS = { currentModelId: 'fake-1', availableModels: [{ modelId: 'fake-1', _meta: { totalContextTokens: 256000 } }, { modelId: 'fake-2', _meta: { totalContextTokens: 128000 } }] };
const config = { model: 'fake-1' };

async function handle({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return send({ id, result: { protocolVersion: Number(process.env.FAKE_ACP_PROTOCOL ?? 1), agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
    case 'session/new':
    case 'session/resume':
    case 'session/load': {
      if (method !== 'session/new' && params.sessionId !== process.env.FAKE_ACP_SESSION) {
        return send({ id, error: { code: -32603, message: 'Path not found.', data: { detail: 'No such file or directory (os error 2)', code: 'FS_NOT_FOUND' } } });
      }
      if (process.env.FAKE_ACP_START_ERROR) return send({ id, error: { code: -32602, message: 'Invalid params', data: process.env.FAKE_ACP_START_ERROR } });
      if (startFailures-- > 0) return send({ id, error: { code: -32603, message: 'Not signed in' } });
      session = params.sessionId ?? randomUUID();
      ({ cwd } = params);
      server = params.mcpServers[0];
      if (!process.env.FAKE_ACP_SKIP_SERVER) await connectServer();
      send({ method: '_x.ai/mcp_initialized', params: { sessionId: session } });
      if (method === 'session/load') await directives.say('old answer');
      return send({ id, result: { ...(params.sessionId ? {} : { sessionId: session }), models: MODELS } });
    }
    case 'session/set_mode':
      mode = params.modeId;
      return send({ id, result: {} });
    case 'session/set_config_option':
      config[params.configId] = params.value;
      return send({ id, result: { configOptions: Object.entries(config).map(([key, currentValue]) => ({ id: key, currentValue })) } });
    case 'session/prompt':
      return prompt(id, params.prompt[0].text);
    case 'session/cancel':
      cancelled = true;
      return onCancel();
  }
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method) return void handle(message);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
});
input.on('close', () => process.exit(0));
