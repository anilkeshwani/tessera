import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { MCP_SERVER } from '../../../src/platform/agentNative';
import { canonicalJson } from '../../../src/platform/canonicalJson';
import { startMcpHttpServer, type McpHttpServer } from './acp_http';
import { type AcpCall, contentText, type DescribedTool, isEmptyRead, type NamedTool } from './acp_tools';
import { isObject, type Json, num, obj, str } from './json';
import type { ProviderContext, Translator, TranslatorIo } from './types';

const PROTOCOL_VERSION = 1;
const RESULT_LIMIT = 20_000;
/** The agent's notice on stdout can overtake its request for the tools, which comes over HTTP. */
const TOOLS_GRACE_MS = 500;

export interface AcpOptions {
  /** The agent's name in messages for the user. */
  label: string;
  /** Name of the app's MCP server in the agent's session. */
  serverName: string;
  /** Extra parameters of `session/new`, `session/resume` and `session/load`. */
  sessionParams?: Json;
  /** The method that continues a session. Only `session/load` replays the history, which is dropped. */
  resume: 'session/resume' | 'session/load';
  /** Session mode to work in, set in new and continued sessions. */
  mode?: string;
  /** Notification the agent sends once it has tried to connect to the MCP servers of the session. */
  serversSettled?: string;
  /** Wait in milliseconds after that notification before a missing request for the vault tools counts. */
  toolsGraceMs?: number;
  /** Options set in a continued session, which keeps its earlier ones whatever the command line says. */
  resumedConfig?: { configId: string; value: string }[];
  describe(call: AcpCall): DescribedTool;
  /** Text of a finished call whose content holds none. */
  rawResult(rawOutput: unknown): string;
  /** Whether a failed resume means that the agent no longer has the session. */
  isLostSession(error: AcpError): boolean;
}

export class AcpError extends Error {
  constructor(readonly code: number, message: string, readonly data: unknown) {
    super(message);
  }
}

interface Turn {
  text: string;
  /** The prompt was sent and not answered yet, so updates and requests belong to this turn. */
  prompting: boolean;
  cancelled: boolean;
  /** The user or the policy refused a call, after which an agent can end its turn by itself. */
  refused: boolean;
  onCancel: () => void;
  cancelling: Promise<void>;
  calls: Map<string, CallState>;
}

interface Search {
  /** Under the agent's own name when the input could not be read. */
  tool: NamedTool;
  /** The agent's name of the tool, or "" when it gave none. */
  name: string;
}

interface SearchTerms {
  type: 'Grep' | 'Glob';
  pattern: string;
  glob: string;
  folder: string;
  /** Whether it can reach more than its folder tells the policy, which judges nothing else. */
  opaque: boolean;
}

interface CallState extends AcpCall {
  id: string;
  shown?: DescribedTool;
  /** The agent's name of the tool in its reports, which a permission request can lack or replace. */
  reportedName: string;
  /** The latest report of a search, whose first report can lack the glob. */
  search?: Search & {
    /** Reported without any input, so there is nothing a request could contradict. */
    blank: boolean;
  };
  finished: boolean;
  /** Permission requests of one call are asked one after another: the renderer keeps one question per call. */
  asking: Promise<void>;
}

type SearchTool = NamedTool & { name: 'Grep' | 'Glob' };
const isSearch = (tool: DescribedTool): tool is SearchTool => typeof tool === 'object' && (tool.name === 'Grep' || tool.name === 'Glob');
/** The agent's own names of its search tools. */
const SEARCH_NAMES = /^(grep|glob)$/i;
/**
 * `*.ext` or `name.ext`, here or in any folder, also below folders named in full. Any other glob could reach a dot folder
 * or the trash, which the folder of the search does not tell.
 */
const PLAIN_GLOB = /^(?:(?!trash\/)[\w -]+\/)*(?:\*\*\/)?(?:\*|[\w -]+(?:\.[\w -]+)*)\.(?!trash$)[\w -]+$/i;
/** Everything in a folder. */
const WHOLE_FOLDER = /^(?:\*{1,2}\/?)+$/;
/** Dot folders, parent folders, the trash, and the braces, brackets and backslashes that can spell them another way. */
const OPAQUE_FOLDER = /(^|\/)\.|\.\.|[{[\\]|trash/i;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function toError(raw: unknown): AcpError {
  const { code, message, data } = obj(raw);
  const detail = str(data) || str(obj(data).message) || str(obj(data).detail);
  return new AcpError(num(code), [str(message) || 'The request failed', detail].filter(Boolean).join(': '), data);
}

/** Speaks the Agent Client Protocol to the CLI and the Claude dialect to the renderer. */
export function acpTranslator(io: TranslatorIo, ctx: ProviderContext, options: AcpOptions): Translator {
  const emit = (message: Json) => {
    if (!disposed) io.toRenderer(JSON.stringify(message));
  };
  const toAgent = (message: Json) => {
    if (!disposed) io.toChild(JSON.stringify({ jsonrpc: '2.0', ...message }));
  };

  let disposed = false;
  let server: McpHttpServer | null = null;
  let ready: Promise<void> | null = null;
  let sessionId = ctx.opts.resume ?? '';
  let model = ctx.opts.model ?? '';
  const contextWindows = new Map<string, number>();
  let counter = 0;
  // The renderer keeps the calls of earlier processes and sessions, where an agent's own ids can repeat.
  const toolPrefix = `toolu_${randomBytes(6).toString('hex')}`;
  let toolCounter = 0;
  const newToolId = () => `${toolPrefix}_${++toolCounter}`;

  /** Turns not finished yet, the running one first. */
  const turns: Turn[] = [];
  let running: Promise<void> = Promise.resolve();
  const active = () => turns.find((t) => t.prompting && !t.cancelled);

  // --- requests in both directions ---

  const calls = new Map<unknown, { resolve(result: Json): void; reject(err: Error): void }>();
  function call(method: string, params: Json): Promise<Json> {
    const id = ++counter;
    return new Promise((resolve, reject) => {
      if (disposed) return reject(new Error('The agent was stopped.'));
      calls.set(id, { resolve, reject });
      toAgent({ id, method, params });
    });
  }

  /** Questions to the renderer. Null stands for no answer: it was withdrawn or the renderer failed. */
  const questions = new Map<unknown, (response: Json | null) => void>();
  function ask(request: Json, withdrawn?: AbortSignal): Promise<Json | null> {
    const request_id = `acp_${++counter}`;
    return new Promise((resolve) => {
      if (disposed || withdrawn?.aborted) return resolve(null);
      questions.set(request_id, resolve);
      withdrawn?.addEventListener('abort', () => withdraw(request_id), { once: true });
      emit({ type: 'control_request', request_id, request });
    });
  }
  function withdraw(request_id: unknown): void {
    const resolve = questions.get(request_id);
    if (!resolve) return;
    questions.delete(request_id);
    emit({ type: 'control_cancel_request', request_id });
    resolve(null);
  }
  function withdrawAll(): void {
    for (const request_id of [...questions.keys()]) withdraw(request_id);
  }

  // --- lines in the Claude dialect ---

  let message: { id: string; text: string } | null = null;
  const event = (e: Json) => emit({ type: 'stream_event', event: e, parent_tool_use_id: null, session_id: sessionId });
  const assistant = (id: string, content: Json[], usage?: Json) =>
    emit({ type: 'assistant', message: { id, role: 'assistant', content, ...(usage ? { usage } : {}) }, parent_tool_use_id: null, session_id: sessionId });
  const user = (content: Json[]) => emit({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: sessionId });

  function writeText(text: string): void {
    if (!text) return;
    if (!message) {
      message = { id: `msg_${randomUUID()}`, text: '' };
      event({ type: 'message_start', message: { id: message.id } });
      event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    }
    message.text += text;
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  }

  function endText(usage?: Json): void {
    if (message) {
      event({ type: 'content_block_stop', index: 0 });
      assistant(message.id, [{ type: 'text', text: message.text }], usage);
    } else if (usage) assistant(`msg_${randomUUID()}`, [], usage);
    message = null;
  }

  function showTool(id: string, { name, input }: NamedTool): void {
    endText();
    assistant(`msg_${randomUUID()}`, [{ type: 'tool_use', id, name, input }]);
  }
  const showResult = (id: string, text: string, isError: boolean) =>
    user([{ type: 'tool_result', tool_use_id: id, content: text.slice(0, RESULT_LIMIT), is_error: isError }]);

  const initLine = () => emit({ type: 'system', subtype: 'init', cwd: ctx.realRoot, session_id: sessionId, model, tools: [] });

  function result(subtype: 'success' | 'error_during_execution', error: string, reply: Json = {}): void {
    const u = obj(obj(reply._meta).usage);
    const cached = num(u.cachedReadTokens);
    const contextWindow = contextWindows.get(model);
    emit({
      type: 'result',
      subtype,
      is_error: error !== '',
      result: error,
      ...(error ? { errors: [error] } : {}),
      session_id: sessionId,
      total_cost_usd: 0,
      usage: {
        input_tokens: Math.max(0, num(u.inputTokens) - cached - num(u.cacheCreationTokens)),
        output_tokens: num(u.outputTokens),
        cache_read_input_tokens: cached,
        cache_creation_input_tokens: num(u.cacheCreationTokens),
      },
      modelUsage: contextWindow ? { [model]: { contextWindow } } : {},
    });
  }

  // --- the vault tools ---

  async function relay(request: Json, gone: AbortSignal): Promise<Json> {
    const answer = await ask({ subtype: 'mcp_message', server_name: MCP_SERVER, message: request }, gone);
    const reply = obj(answer?.mcp_response);
    if (!('result' in reply) && !('error' in reply)) return { jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'The app did not answer.' } };
    return { ...reply, jsonrpc: '2.0', id: request.id };
  }

  let listing: Promise<Json> | null = null;
  let toolsTimer: NodeJS.Timeout | undefined;
  let toolsMissing = false;

  /** Warns once when the agent never asked for the vault tools or got none. */
  function checkTools(): void {
    clearTimeout(toolsTimer);
    toolsTimer = setTimeout(async () => {
      const { tools } = obj((await listing)?.result);
      if (disposed || toolsMissing || (Array.isArray(tools) && tools.length)) return;
      toolsMissing = true;
      io.warn(`${options.label} did not load the vault tools.\n`);
    }, options.toolsGraceMs ?? TOOLS_GRACE_MS);
  }

  async function onMcpRequest(request: Json, gone: AbortSignal): Promise<Json> {
    if (request.method === 'tools/list') return (listing = relay(request, gone));
    if (request.method !== 'tools/call') return relay(request, gone);
    // Work the agent goes on with after a turn has no user to ask.
    if (!active()) return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: 'The turn has ended.' }], isError: true } };
    const params = obj(request.params);
    const id = newToolId();
    showTool(id, { name: `mcp__${MCP_SERVER}__${str(params.name)}`, input: obj(params.arguments) });
    // With this id the renderer asks the user about a tool that writes before it runs it.
    const reply = await relay({ ...request, params: { ...params, _meta: { ...obj(params._meta), 'claudecode/toolUseId': id } } }, gone);
    const { content, isError } = obj(reply.result);
    const text = reply.error ? str(obj(reply.error).message) : (Array.isArray(content) ? content : []).map((c) => str(obj(c).text)).join('');
    showResult(id, text, !!reply.error || isError === true);
    return reply;
  }

  // --- updates and requests of the agent ---

  function mergeCall(turn: Turn, update: Json): CallState {
    const key = str(update.toolCallId);
    let state = turn.calls.get(key);
    if (!state) {
      state = { id: newToolId(), name: '', kind: '', title: '', raw: {}, content: undefined, reportedName: '', finished: false, asking: Promise.resolve() };
      turn.calls.set(key, state);
    }
    return Object.assign(state, callFields(update, state));
  }

  function callFields(update: Json, before?: AcpCall): AcpCall {
    return {
      name: str(obj(obj(update._meta)['x.ai/tool']).name) || (before?.name ?? ''),
      kind: str(update.kind) || (before?.kind ?? ''),
      title: str(update.title) || (before?.title ?? ''),
      raw: isObject(update.rawInput) ? update.rawInput : (before?.raw ?? {}),
      content: update.content ?? before?.content,
    };
  }

  function showCall(state: CallState, described = options.describe(state)): void {
    if (typeof state.shown === 'object') return;
    state.shown = described;
    if (typeof state.shown === 'object') showTool(state.id, state.shown);
  }

  function onUpdate(update: Json): void {
    // Without a prompt this is the history of a loaded session or a late word.
    const turn = turns.find((t) => t.prompting);
    if (!turn) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return writeText(str(obj(update.content).text));
      case 'tool_call':
      case 'tool_call_update': {
        const state = mergeCall(turn, update);
        state.reportedName = callFields(update).name || state.reportedName;
        const done = update.status === 'completed' || update.status === 'failed';
        // The first report can lack the input or a readable title, which the next one brings.
        const named = options.describe(state);
        if (typeof named === 'object' && (isSearch(named) || state.kind === 'search' || SEARCH_NAMES.test(state.reportedName))) {
          state.search = { tool: named, name: state.reportedName, blank: !Object.keys(state.raw).length };
        }
        const telling = done || update.sessionUpdate === 'tool_call_update' || (typeof named === 'object' && named.name !== options.label);
        if (telling && !isEmptyRead(named)) showCall(state, state.shown ?? named);
        if (!done || state.finished) return;
        state.finished = true;
        // A command that ran and failed counts as completed in ACP.
        const failed = update.status === 'failed' || num(obj(update.rawOutput).exit_code) !== 0;
        if (typeof state.shown === 'object') showResult(state.id, contentText(update.content) || options.rawResult(update.rawOutput), failed);
      }
    }
  }

  /** Relative to the vault, whose own path can hold a dot folder that says nothing about the search. */
  function inVault(p: string): string {
    const root = [ctx.realRoot, ctx.vaultRoot].find((r) => p === r || p.startsWith(`${r}/`));
    return root === undefined ? p : p.slice(root.length + 1);
  }
  const isOpaqueFolder = (folder: string) => OPAQUE_FOLDER.test(inVault(folder));
  const place = (folder: string) => inVault(path.resolve(ctx.realRoot, folder));
  const isTrash = (folder: string) =>
    !folder.split(/[\\/]/).includes('..') &&
    [ctx.realRoot, ctx.vaultRoot].some((r) => {
      const trash = path.resolve(r, '.trash').toLowerCase();
      const p = path.resolve(folder).toLowerCase();
      return p === trash || p.startsWith(trash + path.sep);
    });

  function searchTerms({ tool, name }: Search): SearchTerms | undefined {
    if (!isSearch(tool)) return undefined;
    const pattern = str(tool.input.pattern);
    const glob = tool.name === 'Glob' ? pattern : str(tool.input.glob);
    const folder = str(tool.input.path) || ctx.realRoot;
    // Only the agent's own name tells that the pattern is matched against text and not against file names.
    const globs = name.toLowerCase() === 'grep' ? [glob] : [glob, pattern];
    // A list of names gives no content away. In the vault's top folder it would still show the app's own folders.
    const lists = tool.name === 'Glob' && WHOLE_FOLDER.test(glob) && place(folder) !== place('');
    return { type: tool.name, pattern, glob, folder, opaque: isOpaqueFolder(folder) || (!lists && globs.some((g) => g !== '' && !PLAIN_GLOB.test(g))) };
  }

  /**
   * A search is asked about as a read of its folder, because the policy judges reads by path. The rest of the
   * input goes along for the user to see. One the folder does not describe goes out under the agent's own name,
   * which the policy always asks about. An agent can itself ask to read the folder, without naming the pattern,
   * so the request is held against the search the call was reported as.
   */
  function asPermission(request: Search, reported?: Search): NamedTool {
    const { tool } = request;
    const own = searchTerms(request);
    if (!own && !reported) return tool;
    const told = reported && searchTerms(reported);
    // Grok names the vault folder with an empty path.
    const folder = own?.folder ?? (tool.name === 'Read' ? str(tool.input.file_path) || ctx.realRoot : '');
    const search = own ?? told;
    // A search inside the trash stays a read of that folder, which the policy refuses outright.
    const inTrash = [folder, told?.folder ?? ''].find((f) => f && isTrash(f));
    if (inTrash) return { name: 'Read', input: { file_path: path.resolve(inTrash), pattern: search?.pattern } };
    if (tool.name === options.label) return tool;
    const agrees =
      !reported ||
      (told !== undefined &&
        (own ? own.type === told.type && own.pattern === told.pattern && own.glob === told.glob : tool.name === 'Read') &&
        place(folder) === place(told.folder));
    if (!search || !agrees) return { name: options.label, input: { requested: tool, reported: reported?.tool } };
    const { pattern, glob } = search;
    if (own?.opaque || told?.opaque || isOpaqueFolder(folder)) return { name: options.label, input: { search: pattern, ...(glob ? { glob } : {}), folder } };
    // The policy takes a call without a pattern for the read of one file.
    return { name: 'Read', input: { file_path: folder, pattern: pattern || '*', ...(glob ? { glob } : {}) } };
  }

  async function decide(turn: Turn, state: CallState, toolCall: Json): Promise<'allow_once' | 'reject_once' | null> {
    // From the request alone, because that is what the agent will run.
    const request = callFields(toolCall);
    // Only the name of a search is taken from the reports: under others a call can pass without a question.
    const name = request.name || (SEARCH_NAMES.test(state.reportedName) ? state.reportedName : '');
    const described = options.describe({ ...request, name });
    // The app asks the user itself when a call to its own server arrives, and a hidden call only looks up tools.
    if (typeof described !== 'object') return 'allow_once';
    const reject = () => {
      turn.refused = true;
      return 'reject_once' as const;
    };
    // It cannot read anything. One for a reported search is still held against that search.
    if (isEmptyRead(described) && !state.search) return reject();
    showCall(state, described);
    const reported = isSearch(described) && state.search?.blank ? undefined : state.search;
    const { name: tool_name, input } = asPermission({ tool: described, name }, reported);
    const answer = await ask({ subtype: 'can_use_tool', tool_name, input, tool_use_id: state.id });
    if (!answer || turn.cancelled) return null;
    // ACP cannot carry a changed input back, so such an answer must not run the original.
    const unchanged = answer.updatedInput === undefined || canonicalJson(answer.updatedInput) === canonicalJson(input);
    return answer.behavior === 'allow' && unchanged ? 'allow_once' : reject();
  }

  async function onPermission(id: unknown, params: Json): Promise<void> {
    const choices = Array.isArray(params.options) ? params.options.map(obj) : [];
    const answer = (kind: 'allow_once' | 'reject_once' | null) => {
      const choice = kind && choices.find((o) => o.kind === kind);
      toAgent({ id, result: { outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' } } });
    };
    if (params.sessionId !== sessionId) return answer(null);
    const turn = active();
    if (!turn) return answer(turns.some((t) => t.cancelled) ? null : 'reject_once');
    try {
      const toolCall = obj(params.toolCall);
      const state = mergeCall(turn, toolCall);
      const decision = state.asking.then(() => (turn.cancelled ? null : decide(turn, state, toolCall)));
      state.asking = decision.then(() => {}, () => {});
      answer(await decision);
    } catch (err) {
      io.warn(`A permission request of ${options.label} could not be handled: ${errorText(err)}\n`);
      answer('reject_once');
    }
  }

  // --- session and turns ---

  async function connect(): Promise<void> {
    const hello = await call('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'tessera', version: '1' },
    });
    if (hello.protocolVersion !== PROTOCOL_VERSION) throw new Error(`This version of ${options.label} speaks another version of the Agent Client Protocol.`);
    if (!server) {
      const started = await startMcpHttpServer(onMcpRequest);
      if (disposed) return started.close();
      server = started;
    }
    const params = {
      ...options.sessionParams,
      cwd: ctx.realRoot,
      mcpServers: [{ type: 'http', name: options.serverName, url: server.url, headers: [{ name: 'Authorization', value: server.authorization }] }],
    };
    const { resume } = ctx.opts;
    const session = await call(resume ? options.resume : 'session/new', resume ? { ...params, sessionId: resume } : params);
    sessionId = resume ?? str(session.sessionId);
    if (!sessionId) throw new Error(`${options.label} did not start a session.`);
    noteModels(session);
    if (options.mode) await call('session/set_mode', { sessionId, modeId: options.mode });
    if (resume) for (const c of options.resumedConfig ?? []) await call('session/set_config_option', { sessionId, ...c }).then(noteConfig);
  }

  /** Starts the session, unless it runs or is being started. After a failure the next call tries again. */
  function connected(): Promise<void> {
    if (ready) return ready;
    const attempt = connect();
    ready = attempt;
    attempt.catch(() => {
      ready = null;
      sessionId = ctx.opts.resume ?? '';
    });
    return attempt;
  }

  function noteModels(session: Json): void {
    const models = obj(session.models);
    model = str(models.currentModelId) || model;
    for (const m of Array.isArray(models.availableModels) ? models.availableModels.map(obj) : []) {
      const window = num(obj(m._meta).totalContextTokens);
      if (window) contextWindows.set(str(m.modelId), window);
    }
  }
  function noteConfig(reply: Json): void {
    const current = (Array.isArray(reply.configOptions) ? reply.configOptions.map(obj) : []).find((o) => o.id === 'model');
    model = str(current?.currentValue) || model;
  }

  function interrupted(reply?: Json): void {
    endText();
    user([{ type: 'text', text: '[Request interrupted by user]' }]);
    result('error_during_execution', '', reply);
  }

  function startFailed(err: unknown): void {
    if (ctx.opts.resume && err instanceof AcpError && options.isLostSession(err)) {
      return result('error_during_execution', `No conversation found with session ID: ${ctx.opts.resume}`);
    }
    result('error_during_execution', errorText(err));
  }

  async function runTurn(turn: Turn): Promise<void> {
    try {
      if (!turn.cancelled) await Promise.race([connected(), turn.cancelling]);
    } catch (err) {
      return turn.cancelled ? interrupted() : startFailed(err);
    }
    if (turn.cancelled) return interrupted();
    initLine();
    turn.prompting = true;
    try {
      const reply = await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: turn.text }] });
      if (turn.cancelled) return interrupted(reply);
      const context = num(obj(reply._meta).totalTokens);
      endText(context ? { input_tokens: context, output_tokens: 0 } : undefined);
      const reason = str(reply.stopReason);
      if (reason === 'end_turn' || (reason === 'cancelled' && turn.refused)) return result('success', '', reply);
      result('error_during_execution', reason === 'refusal' ? `${options.label} refused to continue.` : `${options.label} stopped early (${reason || 'no reason given'}).`, reply);
    } catch (err) {
      if (turn.cancelled) return interrupted();
      endText();
      result('error_during_execution', errorText(err));
    } finally {
      turn.prompting = false;
    }
  }

  function onUserMessage(line: Json): void {
    const { content } = obj(line.message);
    const text = typeof content === 'string' ? content : (Array.isArray(content) ? content : []).map((c) => str(obj(c).text)).join('');
    let onCancel = () => {};
    const cancelling = new Promise<void>((resolve) => (onCancel = resolve));
    const turn: Turn = { text, prompting: false, cancelled: false, refused: false, onCancel, cancelling, calls: new Map() };
    turns.push(turn);
    running = running
      .then(() => runTurn(turn))
      .catch((err) => io.warn(`${errorText(err)}\n`))
      .finally(() => turns.splice(turns.indexOf(turn), 1));
  }

  function interrupt(): void {
    const prompting = turns.some((t) => t.prompting);
    for (const t of turns) {
      t.cancelled = true;
      t.onCancel();
    }
    if (!prompting) return;
    toAgent({ method: 'session/cancel', params: { sessionId } });
    withdrawAll();
  }

  function onRendererRequest(line: Json): void {
    const { subtype } = obj(line.request);
    const reply = (response: Json) => emit({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response } });
    if (subtype === 'initialize') {
      reply({ commands: [] });
      void connected().catch(() => {});
    } else if (subtype === 'interrupt') {
      reply({ still_queued: [] });
      interrupt();
    } else {
      emit({ type: 'control_response', response: { subtype: 'error', request_id: line.request_id, error: 'Not supported' } });
    }
  }

  function onAgentMessage(line: Json): void {
    if (typeof line.method !== 'string') {
      const waiting = calls.get(line.id);
      calls.delete(line.id);
      if (line.error !== undefined) waiting?.reject(toError(line.error));
      else waiting?.resolve(obj(line.result));
    } else if (line.id !== undefined) {
      if (line.method === 'session/request_permission') void onPermission(line.id, obj(line.params));
      else toAgent({ id: line.id, error: { code: -32601, message: 'Method not found' } });
    } else if (line.method === 'session/update') {
      const params = obj(line.params);
      if (params.sessionId === sessionId) onUpdate(obj(params.update));
    } else if (line.method === options.serversSettled) checkTools();
  }

  /** A line that cannot be read must not end the app's main process. */
  function guarded(line: string, handle: (message: Json) => void): void {
    if (disposed || !line.trim()) return;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isObject(parsed)) handle(parsed);
    } catch (err) {
      io.warn(`A message of ${options.label} was ignored: ${errorText(err)}\n`);
    }
  }

  return {
    start() {},
    childLine: (line) => guarded(line, onAgentMessage),
    rendererLine: (line) =>
      guarded(line, (m) => {
        if (m.type === 'user') onUserMessage(m);
        else if (m.type === 'control_request') onRendererRequest(m);
        else if (m.type === 'control_response') {
          const { request_id, subtype, response } = obj(m.response);
          const resolve = questions.get(request_id);
          questions.delete(request_id);
          resolve?.(subtype === 'success' ? obj(response) : null);
        }
      }),
    dispose() {
      if (disposed) return;
      withdrawAll();
      disposed = true;
      clearTimeout(toolsTimer);
      server?.close();
      for (const { reject } of calls.values()) reject(new Error('The agent was stopped.'));
      calls.clear();
    },
  };
}
