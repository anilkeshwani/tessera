import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { extraAccess, isObject, itemCall, itemResult, type Json, list, num, obj, patchChanges, plainCommand, str } from './codex_items';
import type { ProviderContext, Translator, TranslatorIo } from './types';

const SERVER = 'tessera';
const APPROVAL_POLICY = 'untrusted';
/** How long a failed turn may take to report its end after its last error. */
const ERROR_GRACE_MS = 2000;
/** Codex announces a command just before it asks about it, so a missing request shows only after a moment. */
const APPROVAL_GRACE_MS = 1000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const TOO_LARGE = 'The change is too large to review, so it was refused.';
const PATCH_CHANGED = 'The patch changed while it waited for approval, so it was refused.';
const COMMAND_CHANGED = 'The command changed while it waited for approval, so it was refused.';
const UNASKED = 'Codex ran a command without asking, so the turn was stopped.';
const NO_APPROVALS = 'This Codex version does not support asking before every command, so the app will not run it.';
const LOST_THREAD = /no rollout found|thread (?:id )?not found|invalid thread id/i;

type RpcId = string | number;
type Reply = { result: Json } | { error: string };
type Answer = { allow: true } | { allow: false; message: string };

interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
}

interface Turn {
  /** Codex's id, known once it accepted the turn. */
  id: string | null;
  /** `turn/start` was sent, so only Codex can end the turn. */
  sent: boolean;
  interrupted: boolean;
  interruptSent: boolean;
  error: string | null;
  /** Why the app stopped the turn itself, which makes it a failed one. */
  halted: string | null;
  /** Thread totals before this turn. */
  before: Usage | null;
  usage: Usage;
  timer?: NodeJS.Timeout;
}

/** A request of Codex without an answer yet. */
interface Open {
  /** The question to the user, once asked. */
  question?: string;
  /** The item it would let run. */
  itemId?: string;
  /** The transcript row that shows it. */
  toolId?: string;
}

class LostThread extends Error {}

const NO_USAGE: Usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };

/** Codex counts cached tokens as input; the Claude dialect lists them apart. */
function toUsage(v: unknown): Usage {
  const u = obj(v);
  const cached = num(u.cachedInputTokens);
  return { input_tokens: Math.max(0, num(u.inputTokens) - cached), output_tokens: num(u.outputTokens), cache_read_input_tokens: cached };
}

const minus = (a: Usage, b: Usage): Usage => ({
  input_tokens: Math.max(0, a.input_tokens - b.input_tokens),
  output_tokens: Math.max(0, a.output_tokens - b.output_tokens),
  cache_read_input_tokens: Math.max(0, a.cache_read_input_tokens - b.cache_read_input_tokens),
});

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const tooLarge = (input: Json) => Buffer.byteLength(JSON.stringify(input)) > MAX_REQUEST_BYTES;

/** What the transcript shows of a call too large to send: a patch by its files, anything else by its start. */
function abridged(input: Json): Json {
  if (!Array.isArray(input.changes)) return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, (typeof v === 'string' ? v : JSON.stringify(v) ?? '').slice(0, 2000)]));
  return { ...(input.request ? { request: input.request } : {}), changes: list(input.changes).slice(0, 200).map(({ path: file, kind, moveTo }) => ({ path: file, kind, ...(moveTo ? { moveTo } : {}) })) };
}

/** Codex cannot tell the model why a request was refused, so the rules are stated up front. */
function instructions({ systemPrompt, allowShell, readOnly }: ProviderContext['opts']): string {
  const shell = allowShell && !readOnly ? 'Every shell command waits for the approval of the user.' : 'Shell commands are turned off: each one is refused, also one that only reads.';
  return `${systemPrompt}\n\nUse the vault tools you were given (search_notes, read_note and the others) to find and read notes. ${shell}`.trim();
}

/** Speaks `codex app-server` JSON-RPC to the CLI and Claude's stream-json dialect to the renderer. */
export function createCodexTranslator(io: TranslatorIo, ctx: ProviderContext): Translator {
  const { opts } = ctx;
  let disposed = false;
  let counter = 0;
  /** Requests to Codex that wait for its answer. */
  const calls = new Map<RpcId, (reply: Reply) => void>();
  /** Requests to the renderer that wait for its answer. */
  const asks = new Map<string, (response: Json) => void>();
  const open = new Map<RpcId, Open>();
  /** Tool use ids by Codex item id. */
  const toolIds = new Map<string, string>();
  /** What each item would do, as Codex last described it: the raw changes of a patch, or a command and its folder. */
  const contents = new Map<string, unknown>();
  /** Commands an approval was requested for. */
  const requested = new Set<string>();
  /** Commands the policy let run. Kept between turns, because a command can outlive its own. */
  const approved = new Set<string>();
  /** Items whose row has its result already. */
  const closed = new Set<string>();
  const denials = new Map<string, string>();
  const streaming = new Set<string>();

  let cwd = ctx.realRoot;
  let model = opts.model ?? '';
  let threadId = '';
  let initSent = false;
  let turn: Turn | null = null;
  const queue: string[] = [];

  // --- lines ---

  const toCodex = (message: Json) => {
    if (!disposed) io.toChild(JSON.stringify(message));
  };
  const emit = (message: Json) => {
    if (!disposed) io.toRenderer(JSON.stringify(message));
  };
  const session = () => ({ parent_tool_use_id: null, session_id: threadId });

  function call(method: string, params: Json): Promise<Reply> {
    const id = ++counter;
    return new Promise((resolve) => {
      calls.set(id, resolve);
      toCodex({ id, method, params });
    });
  }

  async function required(method: string, params: Json): Promise<Json> {
    const reply = await call(method, params);
    if ('error' in reply) throw new Error(reply.error);
    return reply.result;
  }

  function answer(id: RpcId, result: Json): void {
    const request = open.get(id);
    if (!request) return;
    open.delete(id);
    if (request.itemId && result.decision === 'accept') approved.add(request.itemId);
    toCodex({ id, result });
  }

  function ask(request: Json, requestId = `codex_${++counter}`): Promise<Json> {
    return new Promise((resolve) => {
      asks.set(requestId, resolve);
      emit({ type: 'control_request', request_id: requestId, request });
    });
  }

  const mcp = async (message: Json): Promise<Json> => {
    const response = await ask({ subtype: 'mcp_message', server_name: SERVER, message: { jsonrpc: '2.0', ...message } });
    return obj(obj(response.response).mcp_response);
  };

  // --- start ---

  let codexReady: Promise<Reply> | undefined;
  const connect = () =>
    (codexReady ??= call('initialize', {
      clientInfo: { name: 'tessera', title: 'Tessera', version: '1' },
      // Dynamic tools are part of the experimental API.
      capabilities: { experimentalApi: true, requestAttestation: false },
    }).then((reply) => {
      if ('result' in reply) toCodex({ method: 'initialized' });
      return reply;
    }));

  let toolsReady: Promise<Json[]> | undefined;
  const vaultTools = () =>
    (toolsReady ??= (async () => {
      await mcp({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } } });
      await mcp({ method: 'notifications/initialized' });
      const { result } = await mcp({ id: 1, method: 'tools/list' });
      const tools = list(obj(result).tools).filter((t) => str(t.name));
      if (!tools.length) io.warn('Tessera offered Codex no vault tools.\n');
      return tools;
    })());

  /** Codex merges these tables, so a server can only be turned off by its name. */
  async function serversOff(): Promise<Json> {
    const { config } = await required('config/read', { cwd: ctx.realRoot, includeLayers: false });
    return Object.fromEntries(Object.keys(obj(obj(config).mcp_servers)).map((name) => [name, { enabled: false }]));
  }

  /** A version that dropped the policy's name refuses the request that carries it. */
  const rejectsPolicy = (error: string) => /unknown variant/i.test(error) && error.includes(APPROVAL_POLICY);

  async function openThread(): Promise<void> {
    const ready = await connect();
    if ('error' in ready) throw new Error(ready.error);
    const tools = await vaultTools();
    const params: Json = {
      cwd: ctx.realRoot,
      sandbox: 'read-only',
      approvalPolicy: APPROVAL_POLICY,
      approvalsReviewer: 'user',
      developerInstructions: instructions(opts),
      config: { mcp_servers: await serversOff() },
      ...(opts.model ? { model: opts.model } : {}),
    };
    let started: Json;
    if (opts.resume) {
      // A resumed thread keeps the dynamic tools it was started with; the protocol takes no others.
      const reply = await call('thread/resume', { ...params, threadId: opts.resume, excludeTurns: true });
      if ('error' in reply && rejectsPolicy(reply.error)) throw new Error(NO_APPROVALS);
      if ('error' in reply) throw LOST_THREAD.test(reply.error) ? new LostThread(`No conversation found with session ID: ${opts.resume}`) : new Error(reply.error);
      started = reply.result;
    } else {
      const dynamicTools = tools.map((t) => ({ type: 'function', name: t.name, description: str(t.description), inputSchema: isObject(t.inputSchema) ? t.inputSchema : { type: 'object', properties: {} } }));
      const reply = await call('thread/start', { ...params, dynamicTools });
      if ('error' in reply) throw new Error(rejectsPolicy(reply.error) ? NO_APPROVALS : reply.error);
      started = reply.result;
    }
    // Settings an administrator enforces win over the request.
    if (started.approvalPolicy !== APPROVAL_POLICY) throw new Error(NO_APPROVALS);
    if (started.approvalsReviewer !== 'user' || obj(started.sandbox).type !== 'readOnly') {
      throw new Error('Codex did not accept the permission settings of Tessera, so the agent did not start.');
    }
    const id = str(obj(started.thread).id);
    if (!id) throw new Error('Codex started no conversation.');
    threadId = id;
    cwd = str(started.cwd) || ctx.realRoot;
    model = str(started.model) || model;
  }

  let threadReady: Promise<void> | undefined;
  function thread(): Promise<void> {
    return (threadReady ??= openThread().catch((err: unknown) => {
      threadReady = undefined;
      throw err;
    }));
  }

  // --- turns ---

  function sendInit(): void {
    initSent = true;
    emit({ type: 'system', subtype: 'init', session_id: threadId || opts.resume, model, cwd, tools: [] });
  }

  function pump(): void {
    if (turn || disposed) return;
    const text = queue.shift();
    if (text === undefined) return;
    const t: Turn = { id: null, sent: false, interrupted: false, interruptSent: false, error: null, halted: null, before: null, usage: NO_USAGE };
    turn = t;
    run(t, text).catch((err: unknown) => {
      if (turn !== t) return;
      io.warn(`${errorText(err)}\n`);
      // A resumed process that fails before its start is taken for one that lost the conversation.
      if (opts.resume && !initSent && !(err instanceof LostThread)) sendInit();
      finish(t, errorText(err));
    });
  }

  async function run(t: Turn, text: string): Promise<void> {
    await thread();
    if (turn !== t) return;
    sendInit();
    t.sent = true;
    const started = await required('turn/start', {
      threadId,
      input: [{ type: 'text', text, text_elements: [] }],
      approvalPolicy: APPROVAL_POLICY,
      approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      ...(opts.effort ? { effort: opts.effort } : {}),
    });
    if (turn === t) accepted(t, str(obj(started.turn).id));
  }

  function accepted(t: Turn, id: string): void {
    t.id ??= id || null;
    if (t.interrupted) stop(t);
  }

  function stop(t: Turn): void {
    if (!t.id || t.interruptSent) return;
    t.interruptSent = true;
    void call('turn/interrupt', { threadId, turnId: t.id }).then((reply) => {
      // The turn stays open: Codex may still be working, and the renderer ends a process that does not stop.
      if ('error' in reply && turn === t) io.warn(`Codex could not stop: ${reply.error}\n`);
    });
  }

  function interrupt(): void {
    const t = turn;
    if (!t) return;
    t.interrupted = true;
    if (t.sent) stop(t);
    else finish(t, null);
  }

  /** A command got past the policy, so nothing else of this turn may run. */
  function halt(t: Turn, item: Json): void {
    if (turn !== t || t.halted) return;
    const itemId = str(item.id);
    t.halted = UNASKED;
    t.interrupted = true;
    stop(t);
    io.warn(`${UNASKED}\n`);
    // A row that says the command was refused needs a second one that says it ran.
    if (closed.has(itemId)) toolIds.delete(itemId);
    const toolId = showItem(item);
    if (toolId) toolResult(toolId, UNASKED, true);
    closed.add(itemId);
    for (const id of [...open.keys()]) refuse(id, UNASKED);
    clearTimeout(t.timer);
    t.timer = setTimeout(() => finish(t, UNASKED), ERROR_GRACE_MS);
  }

  function finish(t: Turn, error: string | null): void {
    if (turn !== t) return;
    clearTimeout(t.timer);
    turn = null;
    toolIds.clear();
    contents.clear();
    requested.clear();
    closed.clear();
    denials.clear();
    streaming.clear();
    const result = { type: 'result', session_id: threadId, total_cost_usd: 0, usage: t.usage };
    const failure = t.halted ?? error;
    if (t.interrupted && !t.halted) {
      emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, ...session() });
      emit({ ...result, subtype: 'error_during_execution', is_error: false, result: '' });
    } else if (failure !== null) {
      emit({ ...result, subtype: 'error_during_execution', is_error: true, result: failure, errors: [failure] });
    } else {
      emit({ ...result, subtype: 'success', is_error: false, result: '' });
    }
    pump();
  }

  // --- tools in the transcript ---

  const newToolId = () => `toolu_${randomUUID().replaceAll('-', '')}`;

  function toolUse(id: string, name: string, input: Json): void {
    emit({ type: 'assistant', message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, ...session() });
  }

  function toolResult(id: string, content: string, isError: boolean): void {
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...session() });
  }

  function showItem(item: Json): string | undefined {
    const itemId = str(item.id);
    const known = toolIds.get(itemId);
    if (known) return known;
    const shown = itemCall(item, cwd);
    if (!shown) return undefined;
    const id = newToolId();
    toolIds.set(itemId, id);
    toolUse(id, shown.name, tooLarge(shown.input) ? abridged(shown.input) : shown.input);
    return id;
  }

  function startStream(id: string): void {
    if (streaming.has(id)) return;
    streaming.add(id);
    const event = (e: Json) => emit({ type: 'stream_event', event: e, ...session() });
    event({ type: 'message_start', message: { id } });
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  }

  function onItemStarted(item: Json): void {
    const id = str(item.id);
    if (item.type === 'fileChange') describe(id, item.changes, PATCH_CHANGED);
    if (item.type === 'commandExecution') {
      describe(id, commandContent(item), COMMAND_CHANGED);
      const t = turn;
      const check = () => {
        if (t && turn === t && !t.interrupted && !requested.has(id) && !approved.has(id)) halt(t, item);
      };
      // The second step lets a request that arrived while the app was busy be read first.
      setTimeout(() => setImmediate(check), APPROVAL_GRACE_MS).unref();
    }
    // What a web action does is known once it has ended.
    if (item.type !== 'webSearch') showItem(item);
  }

  const commandContent = (item: Json) => [str(item.command), path.resolve(cwd, str(item.cwd))];

  /** Records what an item would do. A question about something else no longer holds. */
  function describe(itemId: string, content: unknown, changed: string): void {
    const same = contents.has(itemId) && isDeepStrictEqual(contents.get(itemId), content);
    contents.set(itemId, content);
    if (same) return;
    if (approved.delete(itemId)) requested.delete(itemId);
    for (const [id, request] of [...open]) if (request.itemId === itemId) refuse(id, changed);
  }

  function onItemCompleted(item: Json): void {
    const id = str(item.id);
    if (item.type === 'agentMessage') {
      if (streaming.delete(id)) emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, ...session() });
      else if (!str(item.text)) return;
      emit({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text: str(item.text) }] }, ...session() });
    } else if (item.type === 'contextCompaction') {
      emit({ type: 'system', subtype: 'compact_boundary', session_id: threadId });
    } else {
      const t = turn;
      if (t && !t.interrupted && item.type === 'commandExecution' && !approved.has(id) && item.status !== 'declined' && !(denials.has(id) && item.status === 'failed')) return halt(t, item);
      if (closed.has(id)) {
        if (t?.halted || item.status !== 'completed') return;
        // Codex went ahead all the same, which the transcript must show.
        toolIds.delete(id);
      }
      const toolId = showItem(item);
      if (!toolId) return;
      const { text, error } = itemResult(item, denials.get(id));
      toolResult(toolId, text, error);
    }
  }

  function onUsage(t: Turn, usage: Json): void {
    const total = toUsage(usage.total);
    const last = toUsage(usage.last);
    t.before ??= minus(total, last);
    t.usage = minus(total, t.before);
    // The renderer reads the size of the context from assistant messages.
    emit({ type: 'assistant', message: { id: `usage_${++counter}`, role: 'assistant', content: [], usage: last }, ...session() });
  }

  function onNotification(method: string, p: Json): void {
    if (method === 'serverRequest/resolved') return withdraw(p.requestId as RpcId);
    const t = turn;
    if (!t || p.threadId !== threadId) return;
    if (method === 'turn/started') {
      if (t.sent) accepted(t, str(obj(p.turn).id));
      return;
    }
    if (!t.id || (str(p.turnId) || str(obj(p.turn).id)) !== t.id) return;
    switch (method) {
      case 'item/started':
        return onItemStarted(obj(p.item));
      case 'item/completed':
        return onItemCompleted(obj(p.item));
      case 'item/fileChange/patchUpdated':
        return describe(str(p.itemId), p.changes, PATCH_CHANGED);
      case 'item/commandExecution/outputDelta':
        if (!t.interrupted && !approved.has(str(p.itemId))) halt(t, { id: str(p.itemId) });
        return;
      case 'item/agentMessage/delta':
        if (!str(p.delta)) return;
        startStream(str(p.itemId));
        return emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: str(p.delta) } }, ...session() });
      case 'thread/tokenUsage/updated':
        return onUsage(t, obj(p.tokenUsage));
      case 'error': {
        if (p.willRetry === true) return emit({ type: 'system', subtype: 'api_retry', session_id: threadId });
        const message = str(obj(p.error).message) || 'Codex reported an error.';
        t.error = message;
        clearTimeout(t.timer);
        t.timer = setTimeout(() => finish(t, message), ERROR_GRACE_MS);
        return;
      }
      case 'turn/completed': {
        const { status, error } = obj(p.turn);
        if (status === 'interrupted') t.interrupted = true;
        return finish(t, status === 'failed' ? str(obj(error).message) || t.error || 'The turn failed.' : null);
      }
    }
  }

  // --- requests of Codex ---

  /** Codex no longer waits for an answer, so the question to the user goes away. */
  function withdraw(id: RpcId): void {
    const question = open.get(id)?.question;
    open.delete(id);
    if (!question) return;
    asks.delete(question);
    emit({ type: 'control_cancel_request', request_id: question });
  }

  /** Declines a request without the user's answer and says why in its row. */
  function refuse(id: RpcId, why: string): void {
    const request = open.get(id);
    if (!request?.toolId) return;
    const { question, itemId, toolId } = request;
    answer(id, decision(false));
    if (question) {
      asks.delete(question);
      emit({ type: 'control_cancel_request', request_id: question });
    }
    if (itemId) denials.set(itemId, why);
    if (itemId && toolIds.get(itemId) === toolId) {
      if (closed.has(itemId)) return;
      closed.add(itemId);
    }
    toolResult(toolId, why, true);
  }

  async function permission(id: RpcId, toolId: string, name: string, input: Json, itemId?: string): Promise<Answer> {
    const question = `codex_${++counter}`;
    open.set(id, { question, toolId, itemId });
    const response = await ask({ subtype: 'can_use_tool', tool_name: name, input, tool_use_id: toolId }, question);
    // Withdrawn between the user's answer and this step.
    if (!open.has(id)) return new Promise<never>(() => {});
    const decision = obj(response.response);
    if (response.subtype === 'success' && decision.behavior === 'allow') return { allow: true };
    return { allow: false, message: str(decision.message) || str(response.error) || 'The request was denied.' };
  }

  /** Asks about something without a counterpart among Claude's tools, showing the raw request. */
  async function askRaw(id: RpcId, method: string, p: Json, reply: (allow: boolean) => Json, itemId?: string): Promise<void> {
    const toolId = newToolId();
    const input = { request: method, ...p };
    const large = tooLarge(input);
    toolUse(toolId, 'Codex', large ? abridged(input) : input);
    if (large) {
      toolResult(toolId, TOO_LARGE, true);
      return answer(id, reply(false));
    }
    const a = await permission(id, toolId, 'Codex', input, itemId);
    toolResult(toolId, a.allow ? 'Allowed.' : a.message, !a.allow);
    answer(id, reply(a.allow));
  }

  const decision = (allow: boolean): Json => ({ decision: allow ? 'accept' : 'decline' });

  /** The row of an item to ask about: a new one when the item was refused before. */
  function openRow(itemId: string, item: Json): string {
    if (closed.delete(itemId)) toolIds.delete(itemId);
    return showItem({ ...item, id: itemId })!;
  }

  async function askItem(id: RpcId, p: Json, item: Json, input: Json): Promise<void> {
    const itemId = str(p.itemId);
    const toolId = openRow(itemId, item);
    if (tooLarge(input)) {
      open.set(id, { itemId, toolId });
      return refuse(id, TOO_LARGE);
    }
    const a = await permission(id, toolId, item.type === 'fileChange' ? 'Patch' : 'Bash', input, itemId);
    if (!a.allow) denials.set(itemId, a.message);
    answer(id, decision(a.allow));
  }

  async function askCommand(id: RpcId, method: string, p: Json): Promise<void> {
    const command = str(p.command);
    const itemId = str(p.itemId);
    const isCommand = (p.kind ?? 'command') === 'command';
    if (isCommand) requested.add(itemId);
    const extra = extraAccess(p.additionalPermissions, p.networkApprovalContext);
    const item = { type: 'commandExecution', command, cwd: p.cwd };
    if (extra) {
      // The protocol's `accept` includes the extra access, so there is no answer that allows the command alone.
      const why = `Codex asked to run a command with extra access (${extra}). It cannot be allowed without that access, so the app refused it.`;
      if (closed.delete(itemId)) toolIds.delete(itemId);
      const toolId = toolIds.get(itemId) ?? newToolId();
      if (!toolIds.has(itemId)) {
        const input: Json = { command: plainCommand(command), cwd: path.resolve(cwd, str(p.cwd)), extra };
        toolIds.set(itemId, toolId);
        toolUse(toolId, 'Bash', tooLarge(input) ? abridged(input) : input);
      }
      open.set(id, { itemId, toolId });
      io.warn(`${why}\n`);
      return refuse(id, why);
    }
    // Input for a running program is more than the command alone says.
    if (!command || !isCommand) return askRaw(id, method, p, decision, isCommand ? itemId : undefined);
    if (!contents.has(itemId)) contents.set(itemId, commandContent(item));
    const reason = str(p.reason);
    return askItem(id, p, item, { command: plainCommand(command), cwd: path.resolve(cwd, str(p.cwd)), ...(reason ? { description: reason } : {}) });
  }

  function askPatch(id: RpcId, method: string, p: Json): Promise<void> {
    const raw = contents.get(str(p.itemId));
    const changes = patchChanges(raw, cwd);
    if (!changes) return askRaw(id, method, { ...p, changes: raw ?? null }, decision, str(p.itemId));
    // A plain `accept` covers this patch only, so a `grantRoot` in the request is not granted.
    return askItem(id, p, { type: 'fileChange', changes: raw }, { changes });
  }

  /** The app has no way to judge later uses of a wider sandbox, so it never grants one. */
  function refusePermissions(id: RpcId, method: string, p: Json): void {
    const toolId = newToolId();
    const input = { request: method, permissions: p.permissions ?? null, ...(str(p.reason) ? { reason: p.reason } : {}) };
    toolUse(toolId, 'Codex', tooLarge(input) ? abridged(input) : input);
    const extra = extraAccess(p.permissions);
    toolResult(toolId, `Codex asked for wider access${extra ? ` (${extra})` : ''} and the app refused.`, true);
    answer(id, refusals[method]);
  }

  async function runVaultTool(id: RpcId, p: Json): Promise<void> {
    const toolId = newToolId();
    const name = str(p.tool);
    const input = obj(p.arguments);
    toolUse(toolId, `mcp__${SERVER}__${name}`, input);
    const reply = await mcp({ id: ++counter, method: 'tools/call', params: { name, arguments: input, _meta: { 'claudecode/toolUseId': toolId } } });
    const result = obj(reply.result);
    const failure = isObject(reply.error) ? str(reply.error.message) || 'The tool failed.' : null;
    const text = failure ?? list(result.content).map((c) => str(c.text)).join('');
    const isError = failure !== null || result.isError === true || !isObject(reply.result);
    toolResult(toolId, text, isError);
    answer(id, { contentItems: [{ type: 'inputText', text }], success: !isError });
  }

  const refusals: Record<string, Json> = {
    'item/commandExecution/requestApproval': decision(false),
    'item/fileChange/requestApproval': decision(false),
    'item/permissions/requestApproval': { permissions: {}, scope: 'turn' },
    'mcpServer/elicitation/request': { action: 'decline', content: null, _meta: null },
    'item/tool/requestUserInput': { answers: {} },
    'item/tool/call': { contentItems: [{ type: 'inputText', text: 'The turn has ended.' }], success: false },
  };

  async function onRequest(id: RpcId, method: string, p: Json): Promise<void> {
    const refusal = refusals[method];
    if (!refusal) return toCodex({ id, error: { code: -32601, message: `Tessera does not support ${method}` } });
    open.set(id, {});
    if (!turn?.id || p.threadId !== threadId || p.turnId !== turn.id || turn.interrupted) return answer(id, refusal);
    try {
      switch (method) {
        case 'item/commandExecution/requestApproval':
          return await askCommand(id, method, p);
        case 'item/fileChange/requestApproval':
          return await askPatch(id, method, p);
        case 'item/permissions/requestApproval':
          return refusePermissions(id, method, p);
        case 'mcpServer/elicitation/request':
          return await askRaw(id, method, p, (allow) => (allow ? { action: 'accept', content: {}, _meta: null } : refusal));
        case 'item/tool/call':
          return await runVaultTool(id, p);
        default:
          return answer(id, refusal);
      }
    } catch (err) {
      io.warn(`Tessera could not handle a request of Codex: ${errorText(err)}\n`);
      answer(id, refusal);
    }
  }

  // --- input ---

  function onChild(m: Json): void {
    const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null;
    if (typeof m.method === 'string') {
      if (id === null) onNotification(m.method, obj(m.params));
      else void onRequest(id, m.method, obj(m.params));
      return;
    }
    if (id === null) return;
    const resolve = calls.get(id);
    calls.delete(id);
    resolve?.(m.error ? { error: str(obj(m.error).message) || 'Codex refused a request.' } : { result: obj(m.result) });
  }

  function onRenderer(m: Json): void {
    if (m.type === 'control_response') {
      const response = obj(m.response);
      const id = str(response.request_id);
      const resolve = asks.get(id);
      asks.delete(id);
      return resolve?.(response);
    }
    if (m.type === 'control_request') {
      const { subtype } = obj(m.request);
      emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: subtype === 'initialize' ? { commands: [] } : {} } });
      if (subtype === 'initialize') vaultTools().catch((err) => io.warn(`${errorText(err)}\n`));
      else if (subtype === 'interrupt') interrupt();
      return;
    }
    if (m.type === 'user') {
      const { content } = obj(m.message);
      queue.push(typeof content === 'string' ? content : list(content).map((b) => str(b.text)).join('\n'));
      pump();
    }
  }

  function guarded(line: string, handle: (m: Json) => void): void {
    if (disposed || !line.trim()) return;
    try {
      const m: unknown = JSON.parse(line);
      if (isObject(m)) handle(m);
    } catch (err) {
      io.warn(`Tessera ignored a line between Codex and the app: ${errorText(err)}\n`);
    }
  }

  return {
    start: () => void connect(),
    childLine: (line) => guarded(line, onChild),
    rendererLine: (line) => guarded(line, onRenderer),
    dispose() {
      disposed = true;
      clearTimeout(turn?.timer);
      turn = null;
      queue.length = 0;
      calls.clear();
      asks.clear();
      open.clear();
    },
  };
}
