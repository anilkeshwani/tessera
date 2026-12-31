#!/usr/bin/env node
// A stand-in for `codex app-server`, for tests without a network. The message shapes follow codex-cli 0.171.0.
//
// Each line of a user message's text is one directive, run in order:
//   say: <text>             stream the text, then complete the message
//   run: <command>          ask, then run the command
//   unasked: <command>      run the command without asking
//   patch: <path> <text>    ask, then write the file
//   edit: <json>            ask about a patch with these raw changes, without applying it
//   tool: <name> <json>     call a dynamic tool and say its result
//   raw: <method> <json>    send any server request and say the answer
//   note: <method> <json>   send any notification
//   post: <method> <json>   send any server request without waiting for the answer
//   search: <query>         a web search
//   fail: <message>         an `error` notification and a failed turn
//   retry: <message>        an `error` notification that Codex recovers from
//   silent: <message>       an `error` notification without the end of the turn
//   hang                    wait for an interrupt
//   agent: <command>        start another thread that asks to run the command, and wait for an interrupt. Its
//                           last words arrive during the next turn of the main thread
//   late: <method> <json>   wait for an interrupt, then send a notification before the turn ends
//   after: <method> <json>  send a notification of this turn right after the turn ends
//   anything else           treated as `say`
//
// FAKE_CODEX_LOG names a file that gets every line received. FAKE_CODEX_REJECT names a method that
// answers with an error, whose text FAKE_CODEX_REJECTION replaces. FAKE_CODEX_POLICY replaces the approval policy the thread reports.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const KNOWN_THREAD = '01a2cccd-661d-7e81-8277-a24b668c84cf';
const threads = new Set([KNOWN_THREAD]);
const waiting = new Map();
let requests = 0;
let items = 0;
let threadId = '';
let cwd = process.cwd();
let current = null;
/** Stops the turn of another agent, by turn id. */
const agents = new Map();
/** What stopped agents still have to say. */
const lastWords = [];
const total = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 };

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
class Interrupted extends Error {}

function ask(turn, method, params) {
  const id = requests++;
  return new Promise((resolve, reject) => {
    waiting.set(id, resolve);
    turn.signal.addEventListener('abort', () => {
      if (waiting.delete(id)) turn.unresolved.push(id);
      reject(new Interrupted());
    }, { once: true });
    send({ method, id, params: { threadId, turnId: turn.id, startedAtMs: 1, ...params } });
  }).then((answer) => {
    send({ method: 'serverRequest/resolved', params: { threadId, requestId: id } });
    return answer;
  });
}

const note = (turn, method, params) => send({ method, params: { threadId, turnId: turn.id, ...params }, emittedAtMs: 1 });

async function command(turn, script, asks) {
  const item = { type: 'commandExecution', id: `exec-${++items}`, command: `/bin/zsh -lc '${script}'`, cwd, status: 'inProgress', aggregatedOutput: null, exitCode: null };
  note(turn, 'item/started', { item });
  if (asks) {
    const { decision } = await ask(turn, 'item/commandExecution/requestApproval', { kind: 'command', itemId: item.id, command: item.command, cwd, reason: 'Needs it' });
    if (decision !== 'accept') return note(turn, 'item/completed', { item: { ...item, status: 'declined' } });
  }
  const done = spawnSync('sh', ['-c', script], { cwd, encoding: 'utf8', maxBuffer: 1e8 });
  note(turn, 'item/completed', { item: { ...item, status: done.status === 0 ? 'completed' : 'failed', aggregatedOutput: done.stdout + done.stderr || null, exitCode: done.status } });
}

async function patch(turn, changes, apply) {
  const item = { type: 'fileChange', id: `exec-${++items}`, changes, status: 'inProgress' };
  note(turn, 'item/started', { item });
  const { decision } = await ask(turn, 'item/fileChange/requestApproval', { itemId: item.id, reason: null, grantRoot: null });
  if (decision === 'accept') apply?.();
  note(turn, 'item/completed', { item: { ...item, status: decision === 'accept' ? 'completed' : 'declined' } });
}

function say(turn, text) {
  const id = `msg_${++items}`;
  const item = { type: 'agentMessage', id, text: '', phase: 'final_answer' };
  note(turn, 'item/started', { item });
  const half = Math.ceil(text.length / 2);
  for (const delta of [text.slice(0, half), text.slice(half)]) if (delta) note(turn, 'item/agentMessage/delta', { itemId: id, delta });
  note(turn, 'item/completed', { item: { ...item, text } });
}

function countTokens(turn) {
  const last = { inputTokens: 100, cachedInputTokens: 60, outputTokens: 7 };
  for (const key of Object.keys(last)) total[key] += last[key];
  note(turn, 'thread/tokenUsage/updated', { tokenUsage: { total: { ...total }, last, modelContextWindow: 258400 } });
}

async function perform(turn, line) {
  const [, name, rest = ''] = /^(say|run|unasked|patch|edit|tool|raw|note|post|search|fail|retry|silent|late|after|agent):?\s(.*)$/.exec(line) ?? [null, line === 'hang' ? 'hang' : 'say', line];
  const space = rest.indexOf(' ');
  const head = rest.slice(0, space);
  const tail = rest.slice(space + 1);
  const error = () => ({ message: rest, codexErrorInfo: 'other', additionalDetails: null });
  switch (name) {
    case 'run':
    case 'unasked':
      return command(turn, rest, name === 'run');
    case 'patch': {
      const file = path.resolve(cwd, head);
      return patch(turn, [{ path: file, kind: { type: 'add' }, diff: `${tail}\n` }], () => fs.writeFileSync(file, `${tail}\n`));
    }
    case 'edit':
      return patch(turn, JSON.parse(rest));
    case 'tool': {
      const callId = `exec-${++items}`;
      const item = { type: 'dynamicToolCall', id: callId, namespace: null, tool: head, arguments: JSON.parse(tail), status: 'inProgress' };
      note(turn, 'item/started', { item });
      const answer = await ask(turn, 'item/tool/call', { callId, namespace: null, tool: head, arguments: item.arguments });
      note(turn, 'item/completed', { item: { ...item, status: 'completed', ...answer } });
      return say(turn, JSON.stringify(answer));
    }
    case 'raw':
      return say(turn, JSON.stringify(await ask(turn, head, JSON.parse(tail))));
    case 'note':
      return note(turn, head, JSON.parse(tail));
    case 'post':
      return void ask(turn, head, JSON.parse(tail)).catch(() => {});
    case 'search': {
      const item = { type: 'webSearch', id: `exec-${++items}`, query: '', action: null, results: null };
      note(turn, 'item/started', { item });
      return note(turn, 'item/completed', { item: { ...item, query: rest, action: { type: 'search', query: rest }, results: [{ title: 'A page', url: 'https://example.com/' }] } });
    }
    case 'fail':
      note(turn, 'error', { error: error(), willRetry: false });
      throw new Error(rest);
    case 'retry':
      return note(turn, 'error', { error: error(), willRetry: true });
    case 'silent':
      note(turn, 'error', { error: error(), willRetry: false });
      return new Promise(() => {});
    case 'agent': {
      const other = { threadId: randomUUID(), turnId: randomUUID() };
      const item = { type: 'commandExecution', id: `exec-${++items}`, command: rest, cwd, status: 'inProgress' };
      agents.set(other.turnId, () => {
        lastWords.push(
          { method: 'item/completed', params: { ...other, item: { ...item, status: 'declined' } } },
          { method: 'turn/completed', params: { threadId: other.threadId, turn: { id: other.turnId, status: 'interrupted', error: null } } },
        );
      });
      send({ method: 'thread/started', params: { thread: { id: other.threadId, parentThreadId: threadId } } });
      send({ method: 'turn/started', params: { threadId: other.threadId, turn: { id: other.turnId, status: 'inProgress' } } });
      send({ method: 'item/started', params: { ...other, item } });
      send({ method: 'item/commandExecution/requestApproval', id: requests++, params: { ...other, kind: 'command', itemId: item.id, command: rest, cwd } });
      return perform(turn, 'hang');
    }
    case 'after':
      return void turn.after.push(() => note(turn, head, JSON.parse(tail)));
    case 'late':
      return new Promise((_, reject) => turn.signal.addEventListener('abort', () => {
        note(turn, head, JSON.parse(tail));
        reject(new Interrupted());
      }, { once: true }));
    case 'hang':
      return new Promise((_, reject) => turn.signal.addEventListener('abort', () => reject(new Interrupted()), { once: true }));
    default:
      return say(turn, rest);
  }
}

async function run(turn, text) {
  send({ method: 'turn/started', params: { threadId, turn: { id: turn.id, items: [], status: 'inProgress', error: null } } });
  lastWords.splice(0).forEach(send);
  note(turn, 'item/started', { item: { type: 'reasoning', id: `rs_${++items}`, summary: [], content: [] } });
  let status = 'completed';
  let error = null;
  try {
    for (const line of text.split('\n')) await perform(turn, line);
    countTokens(turn);
  } catch (err) {
    status = err instanceof Interrupted ? 'interrupted' : 'failed';
    if (status === 'failed') error = { message: err.message, codexErrorInfo: 'other', additionalDetails: null };
  }
  current = null;
  send({ method: 'turn/completed', params: { threadId, turn: { id: turn.id, items: [], status, error } } });
  for (const notify of turn.after) notify();
  for (const requestId of turn.unresolved) send({ method: 'serverRequest/resolved', params: { threadId, requestId } });
}

function handle(method, params) {
  if (process.env.FAKE_CODEX_REJECT === method) throw new Error(process.env.FAKE_CODEX_REJECTION ?? `${method} was rejected`);
  switch (method) {
    case 'initialize':
      return { userAgent: 'fake/0.171.0', codexHome: process.env.CODEX_HOME ?? '', platformFamily: 'unix', platformOs: 'macos' };
    case 'config/read':
      return { config: { model: 'fake-model', mcp_servers: { mine: { command: 'mine' }, 'with.dot': { command: 'other' } } }, origins: {} };
    case 'thread/start':
    case 'thread/resume': {
      if (method === 'thread/resume' && !threads.has(params.threadId)) throw new Error(`no rollout found for thread id ${params.threadId}`);
      threadId = params.threadId ?? randomUUID();
      threads.add(threadId);
      cwd = params.cwd;
      send({ method: 'thread/started', params: { thread: { id: threadId } } });
      return {
        thread: { id: threadId, cwd, turns: [] },
        model: params.model ?? 'fake-model',
        cwd,
        approvalPolicy: process.env.FAKE_CODEX_POLICY ?? params.approvalPolicy,
        approvalsReviewer: params.approvalsReviewer,
        sandbox: { type: params.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite', networkAccess: false },
      };
    }
    case 'turn/start': {
      const abort = new AbortController();
      const turn = { id: randomUUID(), signal: abort.signal, abort, unresolved: [], after: [] };
      current = turn;
      setImmediate(() => void run(turn, params.input.map((i) => i.text).join('')));
      return { turn: { id: turn.id, items: [], status: 'inProgress', error: null } };
    }
    case 'turn/interrupt':
      if (agents.has(params.turnId)) {
        agents.get(params.turnId)();
        agents.delete(params.turnId);
        return {};
      }
      if (current?.id !== params.turnId) throw new Error('no active turn to interrupt');
      setImmediate(() => current?.abort.abort());
      return {};
    default:
      throw new Error(`unknown method ${method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${line}\n`);
  const { id, method, params, result, error } = JSON.parse(line);
  if (!method) {
    waiting.get(id)?.(result ?? { error });
    waiting.delete(id);
    return;
  }
  if (id === undefined) return;
  try {
    send({ id, result: handle(method, params) });
  } catch (err) {
    send({ error: { code: -32600, message: err.message }, id });
  }
}).on('close', () => process.exit(0));
