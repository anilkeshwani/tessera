#!/usr/bin/env node
// A stand-in for the Claude Code CLI's stream-json mode, for tests without a network.
//
// Each line of a user message's text is one directive, run in order:
//   say: <text>              stream the text, then send the whole assistant message
//   tool: <Name> <json>      ask permission, then run Write, Edit, Read, Bash or mcp__tessera__<name>
//   sleep: <ms>              wait, so a test can interrupt
//   wait-file: <path>        wait until the file exists, so a test decides when the turn goes on
//   hang                     never answer again, ignoring interrupts, SIGTERM and a closed stdin
//   crash: <code>            write to stderr and exit with the code
//   anything else            echoed back as `say`
//
// FAKE_CLAUDE_LOG names a file that gets one JSON line per start with argv and ENABLE_TOOL_SEARCH.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  console.log('0.0.0 (fake)');
  process.exit(0);
}
if (process.env.FAKE_CLAUDE_LOG) {
  fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ argv, env: { ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH } })}\n`);
}

const resumeAt = argv.indexOf('--resume');
const session = resumeAt >= 0 ? argv[resumeAt + 1] : randomUUID();
let prefix = resumeAt >= 0 ? '(resumed) ' : '';
let requests = 0;
let messages = 0;
let tools = 0;
let hanging = false;
let handshake = Promise.resolve();
let turns = Promise.resolve();
/** The running turn; aborting it rejects every wait it is in. */
let current = null;
const waiting = new Map();

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 };

class Interrupted extends Error {}

function abortable(signal, start) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Interrupted());
    signal?.addEventListener('abort', () => reject(new Interrupted()), { once: true });
    start(resolve, reject);
  });
}

function ask(request, signal) {
  const request_id = `fake_${++requests}`;
  return abortable(signal, (resolve) => {
    waiting.set(request_id, resolve);
    send({ type: 'control_request', request_id, request });
  });
}

const mcp = (message, signal) => ask({ subtype: 'mcp_message', server_name: 'tessera', message: { jsonrpc: '2.0', ...message } }, signal);

async function shakeHands() {
  await mcp({ id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: 'fake' } } });
  await mcp({ method: 'notifications/initialized' });
  await mcp({ id: 1, method: 'tools/list' });
}

function say(text) {
  const id = `msg_${++messages}`;
  const event = (e) => send({ type: 'stream_event', event: e, parent_tool_use_id: null, session_id: session });
  const full = prefix + text;
  prefix = '';
  event({ type: 'message_start', message: { id } });
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  const size = Math.max(1, Math.ceil(full.length / 3));
  for (let i = 0; i < full.length; i += size) event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: full.slice(i, i + size) } });
  event({ type: 'content_block_stop', index: 0 });
  send({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text: full }], usage }, parent_tool_use_id: null, session_id: session });
  return full;
}

function bash(command, signal) {
  return abortable(signal, (resolve) => {
    const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    signal.addEventListener('abort', () => child.kill(), { once: true });
    child.on('close', (code) => resolve({ text: out, error: code !== 0 }));
  });
}

async function perform(name, input, signal, toolUseId) {
  if (name === 'Write') {
    fs.writeFileSync(input.file_path, input.content);
    return { text: `Wrote ${input.file_path}`, error: false };
  }
  if (name === 'Edit') {
    const before = fs.readFileSync(input.file_path, 'utf8');
    if (!before.includes(input.old_string)) return { text: 'String to replace not found', error: true };
    fs.writeFileSync(input.file_path, before.replace(input.old_string, () => input.new_string));
    return { text: `Edited ${input.file_path}`, error: false };
  }
  if (name === 'Read') return { text: fs.readFileSync(input.file_path, 'utf8'), error: false };
  if (name === 'Bash') return bash(input.command, signal);
  if (name.startsWith('mcp__tessera__')) {
    const reply = await mcp({ id: ++requests, method: 'tools/call', params: { name: name.slice('mcp__tessera__'.length), arguments: input, _meta: { 'claudecode/toolUseId': toolUseId } } }, signal);
    const answer = reply.response?.mcp_response;
    if (answer?.error) return { text: answer.error.message, error: true };
    return { text: (answer?.result?.content ?? []).map((c) => c.text ?? '').join(''), error: !!answer?.result?.isError };
  }
  return { text: `No such tool: ${name}`, error: true };
}

async function useTool(name, input, signal) {
  const id = `toolu_${++tools}`;
  send({ type: 'assistant', message: { id: `msg_${++messages}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }], usage }, parent_tool_use_id: null, session_id: session });
  const reply = await ask({ subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id }, signal);
  const decision = reply.response ?? {};
  let result;
  if (decision.behavior === 'allow') {
    result = await perform(name, decision.updatedInput ?? input, signal, id).catch((err) => {
      if (err instanceof Interrupted) throw err;
      return { text: String(err.message), error: true };
    });
  } else result = { text: decision.message ?? 'Denied', error: true };
  send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result.text, is_error: result.error }] }, parent_tool_use_id: null, session_id: session });
}

function finish(subtype, result) {
  send({ type: 'result', subtype, is_error: false, result, session_id: session, total_cost_usd: 0.001, usage, modelUsage: { 'fake-model': { contextWindow: 200000 } } });
}

async function turn(text) {
  await handshake;
  current = new AbortController();
  const { signal } = current;
  send({ type: 'system', subtype: 'init', session_id: session, model: 'fake-model', tools: ['Read', 'Edit', 'Write', 'Bash'], cwd: process.cwd() });
  let last = '';
  try {
    for (const line of text.split('\n')) {
      if (signal.aborted) throw new Interrupted();
      const [, directive, rest = ''] = /^(say|tool|sleep|wait-file|crash):\s?(.*)$/.exec(line) ?? [null, line === 'hang' ? 'hang' : null, ''];
      if (directive === 'tool') {
        const space = rest.indexOf(' ');
        await useTool(rest.slice(0, space), JSON.parse(rest.slice(space + 1)), signal);
      } else if (directive === 'sleep') {
        await abortable(signal, (resolve) => setTimeout(resolve, Number(rest)));
      } else if (directive === 'wait-file') {
        while (!fs.existsSync(rest)) await abortable(signal, (resolve) => setTimeout(resolve, 20));
      } else if (directive === 'hang') {
        hanging = true;
        process.on('SIGTERM', () => {});
        setInterval(() => {}, 1000);
        await new Promise(() => {});
      } else if (directive === 'crash') {
        process.stderr.write(`fake crash ${rest}\n`, () => process.exit(Number(rest)));
        await new Promise(() => {});
      } else last = say(directive === 'say' ? rest : line);
    }
    finish('success', last);
  } catch (err) {
    if (!(err instanceof Interrupted)) throw err;
    send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, parent_tool_use_id: null, session_id: session });
    finish('error_during_execution', '');
  }
  current = null;
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write('fake: not JSON\n');
    return;
  }
  if (hanging) return;
  if (message.type === 'control_response') {
    const id = message.response?.request_id;
    waiting.get(id)?.(message.response);
    waiting.delete(id);
  } else if (message.type === 'control_request') {
    const { request_id, request } = message;
    const reply = (response) => send({ type: 'control_response', response: { subtype: 'success', request_id, response } });
    if (request.subtype === 'initialize') {
      reply({ commands: [] });
      handshake = shakeHands();
    } else if (request.subtype === 'interrupt') {
      reply({ still_queued: [] });
      current?.abort();
    }
  } else if (message.type === 'user') {
    const text = message.message.content.map((c) => c.text ?? '').join('');
    turns = turns.then(() => turn(text));
  }
});
input.on('close', () => {
  if (!hanging) process.stdout.write('', () => process.exit(0));
});
