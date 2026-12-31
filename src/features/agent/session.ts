import { batch, createComputed, createMemo, createRoot, createSignal, on } from 'solid-js';
import { createStore, produce, unwrap } from 'solid-js/store';
import { basename, normalizePath } from '@/core/path';
import { AGENT_PROVIDER_NAMES } from '@/platform/agentNative';
import { canonicalJson } from '@/platform/canonicalJson';
import { missingEntries } from './consent';
import { CANCELLED, createMcpServer, type RelayedCall } from './mcpServer';
import { absolutePath, approvalScope, canRemember, commandKey, decide, fetchHost, isPlainPath, patchChanges, rememberLabel, requestPaths, toVaultPath, withoutTexts } from './policy';
import { PROVIDERS } from './providers';
import { buildSystemPrompt } from './systemPrompt';
import {
  type AgentConsent,
  type AgentExit,
  type AgentProvider,
  type AgentSession,
  type AgentStartOptions,
  type CliMessage,
  MCP_SERVER,
  mcpToolName,
  type PermissionDecision,
  type PermissionRequest,
  type PolicyState,
  type ReadRecord,
  type RealPaths,
  type SessionDeps,
  type SessionSnapshot,
  type SessionStatus,
  type SessionUsage,
  type TranscriptItem,
  type VaultTool,
} from './types';
import type { LoggedTurn } from './turns';

declare const __APP_VERSION__: string | undefined;

const IDLE_PROCESS_MS = 10 * 60_000;
const STOP_TIMEOUT_MS = 5000;
/** The main process kills a process two seconds after asking it to end. */
const EXIT_WAIT_MS = 3000;
const RESULT_LIMIT = 4000;
const TITLE_LIMIT = 60;
const UNTITLED = 'New conversation';
/** Lines the CLI's Read tool returns when the call sets no limit. */
const READ_DEFAULT_LINES = 2000;
/** Marks a stderr line that is meant for the user. The translators in the main process write it. */
const WARNING_PREFIX = '[tessera] ';
const MAX_WARNINGS = 5;
const WARNING_LIMIT = 300;
const LOST_CONVERSATION = 'No conversation found';
const STOPPED = 'The user stopped the turn.';
const SETTING_CHANGED = 'The setting changed, so the turn was stopped.';
const TURN_ENDED = 'The turn ended before this request was checked.';
const LINKS_UNKNOWN = 'The symbolic links in this vault could not be checked, so excluded folders cannot be protected. The agent did not start.';

type Json = Record<string, unknown>;
type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;

interface Turn {
  logged: LoggedTurn;
  checkpoint: string | null;
  stopped: boolean;
  /** Why the app stopped the turn. Absent when the user did. */
  stopReason?: string;
  /** The user message reached the CLI, so it will confirm the end of the turn. */
  written: boolean;
  /** Counts the tries to reach the CLI with the message, so an older one stops when the next starts. */
  attempt: number;
  /** Runs in a process that does not resume the conversation, because the CLI seems to have lost it. */
  fresh: boolean;
  /** What the user wrote. Null for a turn the CLI started. */
  text: string | null;
  /** The message as the CLI gets it, once it was sent. */
  message: string | null;
}

/** A question the user has to answer: a permission request of the CLI, or a vault write it did not ask about. */
interface Pending {
  /** The CLI's request that waits for the answer, which it can cancel. */
  requestId?: unknown;
  req: PermissionRequest;
  title: string;
  detail?: string;
  warning?: string;
  /** The user accepted and the request is being checked again. */
  answered: boolean;
  allow(): void;
  deny(message: string): void;
  /** The question went away without an answer. */
  abandon?(): void;
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObject(v) ? v : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const blocks = (message: Json): Json[] => (Array.isArray(message.content) ? message.content.filter(isObject) : []);
/** Electron puts the name of the call before an error of the main process. */
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function resultText(content: unknown): string {
  const text = typeof content === 'string' ? content : blocks({ content }).filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n');
  return text.slice(0, RESULT_LIMIT);
}

/** Ends whatever a finished turn or a closed app left open. */
function settleItem(item: TranscriptItem): void {
  if (item.kind === 'assistant') item.streaming = false;
  if (item.kind !== 'tool') return;
  if (item.status === 'running') item.status = 'error';
  if (item.status === 'awaiting-approval') item.status = 'denied';
  delete item.approval;
}

/** Files the app itself rewrites while a turn runs (layout, caches). Listing them as agent changes would let a restore undo them. */
const isAppState = (path: string) => /^\.tessera\//.test(path) || /^\.obsidian\/workspace[^/]*\.json$/.test(path);

export function createAgentSession(deps: SessionDeps): AgentSession {
  return createRoot((disposeRoot) => {
    const { app, transport, checkpoints, exclusion } = deps;
    const saved = deps.restore ? (JSON.parse(JSON.stringify(deps.restore)) as SessionSnapshot) : undefined;
    saved?.items.forEach(settleItem);

    const id = saved?.id ?? crypto.randomUUID();
    const createdAt = saved?.createdAt ?? Date.now();
    let updatedAt = saved?.updatedAt ?? createdAt;
    let cliSessionId = saved?.cliSessionId ?? null;
    /** Whose session `cliSessionId` is. Another provider cannot continue it. */
    let sessionProvider: AgentProvider = saved ? (saved.provider ?? 'claude') : deps.provider();
    const reads: ReadRecord[] = saved?.reads ?? [];
    const changed = new Set<string>(saved?.changed);

    const [items, setItems] = createStore<TranscriptItem[]>(saved?.items ?? []);
    const [status, setStatus] = createSignal<SessionStatus>('idle');
    const [usage, setUsage] = createSignal<SessionUsage>({ contextTokens: 0, contextWindow: null, costUsd: null });
    const [title, setTitle] = createSignal(saved?.title || UNTITLED);
    /** What a running turn is doing when nothing waits for approval. */
    const [phase, setPhase] = createSignal('Thinking');
    const [waiting, setWaiting] = createSignal(0);

    const toolsByName = new Map(deps.tools.map((t) => [t.name, t]));
    const sessionAllowed = new Set<string>();
    const sessionHosts = new Set<string>();
    const sessionCommands = new Set<string>();
    const forgetApprovals = () => {
      for (const remembered of [sessionAllowed, sessionHosts, sessionCommands]) remembered.clear();
    };
    const pending = new Map<string, Pending>();
    /** Permission requests whose real paths are being looked up, by request id. */
    const resolving = new Set<unknown>();
    /** Vault tool calls of the CLI that have no answer yet, by request id. */
    const relayed = new Map<unknown, RelayedCall>();
    /** By tool use id: writes that were allowed and have not run yet, each good for one call with the same input. */
    const approvedWrites = new Map<string, { tool: string; input: string }>();
    /** Restored paths the agent has not been told about. */
    const restored = new Set<string>(saved?.restoredPending);

    let disposed = false;
    let turn: Turn | null = null;
    let model = '';
    /** The vault folder as the live process reports it: the real path when the vault is opened through a symlink. */
    let cliRoot: string | null = null;
    const checkpointErrors = new Set<string>();
    /** Warnings shown in the latest turn, and after it until the next one. */
    let warned: { turn: Turn | null; count: number } = { turn: null, count: 0 };
    let linkNoticeShown = false;
    /** The last look at the vault's symbolic links failed. */
    let linksUnknown = false;

    let alive = false;
    /** Start options of the live process, without `resume`. */
    let liveKey = '';
    /** `approvalScope` the live process was started under. */
    let liveScope = '';
    let liveProvider = sessionProvider;
    /** The live process was asked to resume `cliSessionId`. */
    let resuming = false;
    /** The live process has reported its start. */
    let initSeen = false;
    /** `cliSessionId` is the session of the live process. */
    let adopted = false;
    let startNotices = deps.startNotices ?? [];
    /** The live process was started read-only. Its tool list is fixed from then on. */
    let liveReadOnly = false;
    /** `sandboxShell` of the live process. */
    let liveSandbox = true;
    /** The live process was started with settings that no longer hold, so its next turn needs another. */
    let outdated = false;
    let liveShell = false;
    /** Counts processes, so an answer computed for one is not sent to the next. */
    let generation = 0;
    let ending: Promise<void> | null = null;
    let endingDone: (() => void) | null = null;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    /** Work on checkpoints runs one at a time, and a new turn waits for it. */
    let work: Promise<unknown> = Promise.resolve();
    function enqueue<T>(fn: () => Promise<T>): Promise<T> {
      const run = work.then(fn);
      work = run.catch(() => {});
      return run;
    }

    // --- transcript ---

    const push = (item: TranscriptItem, at = items.length) => setItems(produce((list) => void list.splice(at, 0, item)));
    const notice = (text: string, level: 'info' | 'error' = 'info', settings = false) => push({ kind: 'notice', id: crypto.randomUUID(), text, level, ...(settings ? { settings } : {}) });

    /** Searched from the end, where live items are. */
    function edit<K extends TranscriptItem['kind']>(kind: K, itemId: string, fn: (item: Extract<TranscriptItem, { kind: K }>) => void): void {
      const i = items.findLastIndex((x) => x.kind === kind && x.id === itemId);
      if (i >= 0) setItems(i, produce((item) => fn(item as Extract<TranscriptItem, { kind: K }>)));
    }
    const findTool = (toolId: string) => items.findLast((x): x is ToolItem => x.kind === 'tool' && x.id === toolId);

    function saveChanged(): void {
      updatedAt = Date.now();
      if (disposed) return;
      try {
        deps.onChange?.(session);
      } catch (err) {
        console.warn('Saving the agent conversation failed', err);
      }
    }

    function underVaultRoot(path: string): string {
      if (!cliRoot || toVaultPath(path, deps.vaultRoot) !== null) return path;
      const inside = toVaultPath(path, cliRoot);
      return inside === null ? path : `${deps.vaultRoot}/${inside}`;
    }

    // --- reads, for citations ---

    function recordRead(path: string, range?: { from?: number; to?: number }): void {
      const record: ReadRecord = { path: normalizePath(path), ...(range ?? {}) };
      if (!reads.some((r) => r.path === record.path && r.from === record.from && r.to === record.to)) reads.push(record);
    }

    function recordFileRead(input: Json): void {
      const path = toVaultPath(underVaultRoot(str(input.file_path)), deps.vaultRoot);
      if (!path) return;
      const ranged = typeof input.offset === 'number' || typeof input.limit === 'number';
      const from = Math.max(1, num(input.offset));
      recordRead(path, ranged ? { from, to: from + (num(input.limit) || READ_DEFAULT_LINES) - 1 } : undefined);
    }

    // --- permissions ---

    const policyState = (): PolicyState => ({
      app,
      mode: deps.consent.consent().mode,
      provider: liveProvider,
      allowShell: deps.consent.consent().allowShell,
      allowWeb: deps.consent.consent().allowWeb,
      vaultRoot: deps.vaultRoot,
      isExcluded: exclusion.isExcluded,
      holdsExcluded: exclusion.holds,
      excludedNames: exclusion.names,
      climbsIntoExcluded: exclusion.climbsIntoExcluded,
      sandboxShell: liveSandbox,
      sessionAllowed,
      sessionHosts,
      sessionCommands,
      tool: (name) => toolsByName.get(name),
    });

    /** The request with its files named under the vault folder the app knows. */
    function placed({ toolName, input }: PermissionRequest): PermissionRequest {
      const changes = toolName === 'Patch' ? patchChanges(input) : null;
      if (changes) {
        return { toolName, input: { ...input, changes: changes.map((c) => ({ ...c, path: underVaultRoot(c.path), ...(c.moveTo ? { moveTo: underVaultRoot(c.moveTo) } : {}) })) } };
      }
      const own = { ...input };
      for (const key of toolName === 'Bash' ? ['cwd'] : ['file_path', 'notebook_path', 'folder']) if (typeof input[key] === 'string') own[key] = underVaultRoot(input[key]);
      return { toolName, input: own };
    }

    async function lookUp(paths: string[]): Promise<RealPaths> {
      const known = paths.flatMap((path) => {
        const absolute = absolutePath(path, deps.vaultRoot);
        return absolute === null ? [] : [{ path, absolute }];
      });
      try {
        const [root, ...real] = await deps.paths.realPaths([deps.vaultRoot, ...known.map((k) => k.absolute)]);
        return { root: root ?? null, paths: new Map(known.map((k, i) => [k.path, real[i] ?? null])) };
      } catch (err) {
        console.warn('Looking up real paths for the agent failed', err);
        return { root: null, paths: new Map() };
      }
    }

    /** Text of the file a request would change, for the policy. */
    async function currentText({ toolName }: PermissionRequest, path: string): Promise<string | undefined> {
      const inside = toolName === 'Read' || toolName === 'Bash' ? null : toVaultPath(path, deps.vaultRoot);
      if (!inside || !isPlainPath(inside) || exclusion.isExcluded(inside)) return undefined;
      try {
        return await app.vault.fs.readText(inside);
      } catch {
        // Mostly a file that the write creates.
        return undefined;
      }
    }

    /**
     * Decides on a request and hands the decision to `then`, with the request as it was judged: at once for a request that names no file,
     * otherwise after its real paths and its current text are known. The policy state is read at that moment.
     */
    function judge(asked: PermissionRequest, then: (d: PermissionDecision, judged: PermissionRequest) => void): void | Promise<void> {
      const req = placed(asked);
      const paths = requestPaths(req, { app, tool: (name) => toolsByName.get(name) });
      const finish = (real?: RealPaths, texts?: (string | undefined)[]) => {
        const currents = new Map(paths.flatMap((p, i): [string, string][] => (texts?.[i] === undefined ? [] : [[p, texts[i]]])));
        const judged: PermissionRequest = { ...req, real, current: texts?.[0], currents };
        batch(() => then(decide(judged, policyState(), (p) => !!app.vault.findCaseInsensitive(p)), judged));
      };
      if (!paths.length) return finish();
      const read = req.toolName === 'Patch' ? paths : paths.slice(0, 1);
      return Promise.all([lookUp(paths), Promise.all(read.map((p) => currentText(req, p)))]).then(([real, texts]) => finish(real, texts));
    }

    /** The CLI can call a tool without asking first, because the user's own CLI settings allow it, so the policy applies here too. */
    async function authorize(tool: VaultTool, input: Json, toolUseId: string | undefined, call: RelayedCall): Promise<string | null> {
      if (tool.kind === 'read') return null;
      const from = generation;
      const asking = turn;
      const req: PermissionRequest = { toolName: mcpToolName(tool.name), input };
      return new Promise((resolve, reject) => {
        const check = (d: PermissionDecision, judged: PermissionRequest): void => {
          if (disposed || from !== generation) return resolve(CANCELLED);
          if (turn !== asking) return resolve(TURN_ENDED);
          if (status() === 'stopping') return resolve(STOPPED);
          const approval = toolUseId === undefined ? undefined : approvedWrites.get(toolUseId);
          if (toolUseId !== undefined) approvedWrites.delete(toolUseId);
          if (call.withdrawn) return resolve(CANCELLED);
          if (d.kind === 'deny') {
            if (toolUseId !== undefined) hideTexts(toolUseId, judged);
            return resolve(d.message);
          }
          if (approval && (approval.tool !== tool.name || approval.input !== canonicalJson(input))) {
            return resolve('This call differs from the one that was approved, so it was refused.');
          }
          if (d.kind === 'allow' || approval) return resolve(null);
          if (toolUseId === undefined || pending.has(toolUseId)) return resolve('This change needs the approval of the user, who could not be asked.');
          upsertTool(toolUseId, req.toolName, input);
          askUser(toolUseId, d, judged, { requestId: call.requestId, req, allow: () => resolve(null), deny: resolve, abandon: () => resolve(CANCELLED) });
        };
        Promise.resolve(judge(req, check)).catch(reject);
      });
    }
    const mcp = createMcpServer({
      app,
      tools: deps.tools,
      ctx: { isExcluded: exclusion.isExcluded, recordRead },
      version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0',
      offers: (tool) => tool.kind === 'read' || !liveReadOnly,
      authorize,
    });

    /** The CLI waits for every answer, so one that cannot be sent is replaced by `fallback`. */
    function respond(requestId: unknown, response: Json, fallback: (error: string) => Json): void {
      const answer = (body: Json) => transport.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: body } });
      try {
        answer(response);
      } catch (err) {
        answer(fallback(errorText(err)));
      }
    }
    const request = (body: Json) => transport.send({ type: 'control_request', request_id: crypto.randomUUID(), request: body });
    const denial = (message: string): Json => ({ behavior: 'deny', message });
    const refuse = (requestId: unknown, message: string) => respond(requestId, denial(message), () => denial('The request was refused.'));

    function allowRequest(requestId: unknown, req: PermissionRequest, toolUseId: string): void {
      const vaultTool = deps.tools.find((t) => t.kind === 'write' && mcpToolName(t.name) === req.toolName);
      if (vaultTool && toolUseId) approvedWrites.set(toolUseId, { tool: vaultTool.name, input: canonicalJson(req.input) });
      respond(requestId, { behavior: 'allow', updatedInput: req.input }, denial);
    }

    function dropPending(toolId: string): Pending | undefined {
      const p = pending.get(toolId);
      pending.delete(toolId);
      countWaiting();
      return p;
    }
    const countWaiting = () => setWaiting([...pending.values()].filter((p) => !p.answered).length);
    const abandonPending = (toolId: string) => dropPending(toolId)?.abandon?.();

    function askUser(toolId: string, d: Extract<PermissionDecision, { kind: 'ask' }>, judged: PermissionRequest, question: Omit<Pending, 'title' | 'detail' | 'warning' | 'answered'>): void {
      pending.set(toolId, { ...question, title: d.title, detail: d.detail, warning: d.warning, answered: false });
      countWaiting();
      edit('tool', toolId, (t) => {
        t.status = 'awaiting-approval';
        t.approval = { title: d.title, detail: d.detail, paths: d.paths, canRemember: canRemember(judged, policyState()), rememberLabel: rememberLabel(judged, policyState()), warning: d.warning, files: d.files };
      });
    }

    function denyPending(toolId: string, message: string): void {
      const p = dropPending(toolId);
      if (!p) return;
      edit('tool', toolId, (t) => {
        t.status = 'denied';
        t.result = message;
        delete t.approval;
      });
      p.deny(message);
    }

    function acceptPending(toolId: string, remember: boolean): void {
      const p = pending.get(toolId);
      if (!p || p.answered) return;
      p.answered = true;
      countWaiting();
      edit('tool', toolId, (t) => {
        t.status = 'running';
        delete t.approval;
      });
      updateToolPhase();
      // The mode, the exclusions, a link or the file may have changed since the question was shown.
      const checked = judge(p.req, (d, judged) => {
        if (pending.get(toolId) !== p) return;
        if (d.kind === 'deny') {
          hideTexts(toolId, judged);
          return denyPending(toolId, d.message);
        }
        if (d.kind === 'ask' && (d.title !== p.title || d.detail !== p.detail || d.warning !== p.warning)) return askUser(toolId, d, judged, p);
        dropPending(toolId);
        if (remember && canRemember(judged, policyState())) {
          const { toolName, input } = judged;
          if (toolName === 'Bash') sessionCommands.add(commandKey(judged, policyState())!);
          else if (toolName === 'WebFetch') sessionHosts.add(fetchHost(input)!);
          else sessionAllowed.add(toolName);
        }
        p.allow();
      });
      checked?.catch((err) => denyPending(toolId, uncheckable(err)));
    }

    function upsertTool(toolId: string, name: string, input: Json): void {
      if (findTool(toolId)) return;
      push({ kind: 'tool', id: toolId, name, input: withoutTexts(placed({ toolName: name, input }), policyState()) ?? input, status: 'running' });
    }

    /** For a target whose real path turned out to be excluded after the call was shown. */
    function hideTexts(toolId: string, judged: PermissionRequest): void {
      const bare = withoutTexts(judged, policyState());
      if (bare) edit('tool', toolId, (t) => void (t.input = bare));
    }

    const uncheckable = (err: unknown) => `Tessera could not check this request: ${errorText(err)}`;

    function onPermissionRequest(requestId: unknown, r: Json): void {
      const req: PermissionRequest = { toolName: str(r.tool_name), input: obj(r.input) };
      const toolId = str(r.tool_use_id) || str(requestId) || crypto.randomUUID();
      const from = generation;
      const asking = turn;
      resolving.add(requestId);
      /** False when the CLI cancelled the request or is gone, so that nothing waits for an answer. */
      const awaited = () => resolving.delete(requestId) && !disposed && from === generation;
      const checked = judge(req, (d, judged) => {
        if (!awaited()) return;
        if (turn !== asking) return refuse(requestId, TURN_ENDED);
        if (status() === 'stopping') return refuse(requestId, STOPPED);
        if (d.kind === 'allow') return allowRequest(requestId, req, str(r.tool_use_id));
        upsertTool(toolId, req.toolName, req.input);
        if (d.kind === 'ask') {
          return askUser(toolId, d, judged, { requestId, req, allow: () => allowRequest(requestId, req, str(r.tool_use_id)), deny: (message) => refuse(requestId, message) });
        }
        hideTexts(toolId, judged);
        edit('tool', toolId, (t) => {
          t.status = 'denied';
          t.result = d.message;
        });
        refuse(requestId, d.message);
      });
      checked?.catch((err) => {
        if (awaited()) refuse(requestId, uncheckable(err));
      });
    }

    // --- messages from the CLI ---

    /** Text blocks still streaming, oldest first. The CLI sends each block's full text when it ends. */
    let streams: { messageId: string; itemId: string }[] = [];
    let messageId = '';
    let newBlock = true;

    function onStreamEvent(ev: Json): void {
      if (ev.type === 'message_start') {
        messageId = str(obj(ev.message).id);
        newBlock = true;
      } else if (ev.type === 'content_block_start') {
        newBlock = true;
        if (obj(ev.content_block).type === 'thinking') setPhase('Thinking');
      } else if (ev.type === 'content_block_delta') {
        const delta = obj(ev.delta);
        const text = str(delta.text);
        if (delta.type !== 'text_delta' || !text) return;
        setPhase('Writing');
        const open = newBlock ? undefined : streams.at(-1);
        newBlock = false;
        if (open) return edit('assistant', open.itemId, (a) => void (a.text += text));
        const itemId = crypto.randomUUID();
        streams.push({ messageId, itemId });
        push({ kind: 'assistant', id: itemId, text, streaming: true });
      }
    }

    function onAssistant(message: Json): void {
      const u = obj(message.usage);
      const contextTokens = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
      if (contextTokens) setUsage((prev) => ({ ...prev, contextTokens }));
      for (const b of blocks(message)) {
        if (b.type === 'text') {
          const text = str(b.text);
          const i = streams.findIndex((s) => s.messageId === str(message.id));
          if (i >= 0) {
            const [{ itemId }] = streams.splice(i, 1);
            newBlock = true;
            edit('assistant', itemId, (a) => {
              a.text = text;
              a.streaming = false;
            });
          } else if (text) {
            push({ kind: 'assistant', id: crypto.randomUUID(), text, streaming: false });
          }
        } else if (b.type === 'tool_use' && str(b.id)) {
          upsertTool(str(b.id), str(b.name), obj(b.input));
          updateToolPhase();
        }
      }
    }

    function onToolResults(message: Json): void {
      for (const b of blocks(message)) {
        const toolId = str(b.tool_use_id);
        const tool = b.type === 'tool_result' ? findTool(toolId) : undefined;
        if (!tool) continue;
        abandonPending(toolId);
        const failed = b.is_error === true;
        if (tool.name === 'Read' && !failed && tool.status !== 'denied') recordFileRead(tool.input);
        edit('tool', toolId, (t) => {
          if (t.status !== 'denied') t.status = failed ? 'error' : 'done';
          t.result = resultText(b.content);
          delete t.approval;
        });
        updateToolPhase();
      }
    }

    function updateToolPhase(): void {
      for (let i = items.length - 1; i >= 0 && items[i].kind !== 'user'; i--) {
        const item = items[i];
        if (item.kind === 'tool' && item.status === 'running') return void setPhase(toolPhrase(item));
      }
      setPhase('Thinking');
    }

    function toolPhrase({ name, input }: ToolItem): string {
      const short = name.replace(`mcp__${MCP_SERVER}__`, '');
      if (short === 'Patch') return 'Editing files';
      const file = basename(str(input.file_path) || str(input.notebook_path) || str(input.path) || str(input.from));
      if (short === 'Bash') return 'Running a command';
      if (/^(Grep|Glob|search_|find_|list_)/.test(short)) return 'Searching notes';
      if (file && /^(Read$|read_)/.test(short)) return `Reading ${file}`;
      if (file && short === 'Delete') return `Deleting ${file}`;
      if (file && (/^(Edit|Write|NotebookEdit)$/.test(short) || toolsByName.get(short)?.kind === 'write')) return `Editing ${file}`;
      return `Using ${short}`;
    }

    function onSystem(m: CliMessage): void {
      if (m.subtype === 'init') {
        initSeen = true;
        // The old id is replaced only here, so a CLI that cannot start does not cost the conversation. One
        // whose session failed reports no id.
        if (str(m.session_id)) {
          if (!adopted && cliSessionId !== null) {
            if (sessionProvider !== liveProvider) notice(`This conversation continues with ${AGENT_PROVIDER_NAMES[liveProvider]}, which does not have the earlier messages.`);
            else if (!resuming) notice("The agent's memory of this conversation is no longer available. It continues without it.");
          }
          adopted = true;
          sessionProvider = liveProvider;
          cliSessionId = str(m.session_id);
        }
        model = str(m.model);
        // Only the first report: a shell command can change the folder later.
        cliRoot ??= str(m.cwd) || null;
        // The CLI starts a turn on its own when a background command finishes.
        if (!turn && alive && !ending) {
          const t: Turn = { logged: deps.turns.begin(), checkpoint: null, stopped: false, written: true, attempt: 0, fresh: false, text: null, message: null };
          turn = t;
          clearTimeout(idleTimer);
          setPhase('Thinking');
          setStatus('running');
          void enqueue(takeSnapshot).then((c) => (t.checkpoint = c));
        }
      } else if (m.subtype === 'permission_denied') {
        abandonPending(str(m.tool_use_id));
        edit('tool', str(m.tool_use_id), (t) => {
          t.status = 'denied';
          delete t.approval;
        });
        updateToolPhase();
      } else if (m.subtype === 'compact_boundary') {
        notice('The conversation was compacted to free up context.');
      } else if (m.subtype === 'session_dropped') {
        // It can hold results the user did not approve, so no later process may continue it.
        if (cliSessionId === null || m.session_id !== cliSessionId) return;
        cliSessionId = null;
        // The end of a running turn saves it.
        if (!turn) saveChanged();
      } else if (m.subtype === 'api_retry') {
        setPhase('Retrying');
      }
    }

    function onResult(m: CliMessage): void {
      if (m.is_error === true && turn?.written) {
        const errors = [m.result, ...(Array.isArray(m.errors) ? m.errors : [])].map(str).join('\n');
        if (lostConversation(turn, errors)) return void startOver(turn);
      }
      const models = obj(m.modelUsage);
      const windows = Object.values(models).map((x) => num(obj(x).contextWindow));
      const contextWindow = num(obj(models[model]).contextWindow) || Math.max(0, ...windows);
      setUsage((prev) => ({
        ...prev,
        contextWindow: contextWindow || prev.contextWindow,
        costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : prev.costUsd,
      }));
      // Without a message sent, this is a late word from a process that is being replaced.
      if (!turn?.written) return;
      if (m.is_error === true && !turn.stopped) notice(str(m.result) || str(m.subtype) || 'The agent reported an error.', 'error');
      endTurn(turn);
    }

    async function onMcpMessage(requestId: unknown, message: unknown): Promise<void> {
      const from = generation;
      const call: RelayedCall = { requestId, withdrawn: false };
      relayed.set(requestId, call);
      const reply = await mcp.handle(message, call);
      relayed.delete(requestId);
      if (from !== generation || disposed || call.withdrawn) return;
      respond(requestId, { mcp_response: reply ?? { jsonrpc: '2.0', result: {}, id: 0 } }, () => ({
        mcp_response: {
          jsonrpc: '2.0',
          id: reply?.id ?? 0,
          result: { content: [{ type: 'text', text: 'The result was too large to return. Ask for less at a time.' }], isError: true },
        },
      }));
    }

    function onControlRequest(m: CliMessage): void {
      const r = obj(m.request);
      if (r.subtype === 'mcp_message' && r.server_name === MCP_SERVER) {
        onMcpMessage(m.request_id, r.message).catch((err) => console.warn('The agent tool server failed', err));
      } else if (r.subtype === 'can_use_tool') {
        try {
          onPermissionRequest(m.request_id, r);
        } catch (err) {
          resolving.delete(m.request_id);
          refuse(m.request_id, uncheckable(err));
        }
      } else {
        respond(m.request_id, {}, () => ({}));
      }
    }

    function onMessage(m: CliMessage): void {
      switch (m.type) {
        case 'control_request':
          return onControlRequest(m);
        case 'control_cancel_request': {
          resolving.delete(m.request_id);
          const call = relayed.get(m.request_id);
          if (call) call.withdrawn = true;
          const hit = [...pending].find(([, p]) => p.requestId === m.request_id);
          if (!hit) return;
          abandonPending(hit[0]);
          return edit('tool', hit[0], (t) => {
            t.status = 'denied';
            delete t.approval;
          });
        }
        case 'system':
          return onSystem(m);
        case 'result':
          return onResult(m);
        case 'user':
          // A subagent's calls are in the transcript only when they asked the user, and those still need their result.
          return onToolResults(obj(m.message));
        case 'assistant':
          return (m.parent_tool_use_id ?? null) === null ? onAssistant(obj(m.message)) : undefined;
        case 'stream_event':
          return (m.parent_tool_use_id ?? null) === null ? onStreamEvent(obj(m.event)) : undefined;
      }
    }

    // --- process ---

    async function startOptions(provider: AgentProvider): Promise<AgentStartOptions> {
      const c = deps.consent.consent();
      const exclude = exclusion.paths();
      return {
        vaultId: deps.vaultId,
        provider,
        model: deps.models[provider],
        effort: deps.effort || undefined,
        exclude,
        allowShell: c.allowShell,
        allowWeb: c.allowWeb,
        readOnly: c.mode === 'read-only',
        // The switch belongs to Claude Code and is hidden for others.
        sandboxShell: provider !== 'claude' || c.sandboxShell,
        systemPrompt: await buildSystemPrompt(app, exclude, exclusion.isExcluded),
        cliPath: c.cliPaths[provider],
      };
    }

    /** Ends an idle or outdated process. The next start waits, because both would write one conversation file. */
    function endProcess(): Promise<void> {
      if (ending) return ending;
      const wait = new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          ending = null;
          endingDone = null;
          alive = false;
          resolve();
        };
        const timer = setTimeout(done, EXIT_WAIT_MS);
        endingDone = done;
      });
      ending = wait;
      transport.stop();
      return wait;
    }

    /** Resolves when the process that is being stopped has exited, so that its last edits are on disk. */
    function processEnd(): Promise<void> {
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          off();
          resolve();
        };
        const timer = setTimeout(done, EXIT_WAIT_MS);
        const off = transport.onExit(done);
      });
    }

    /** Starts run one after another: a message sent after a stopped one must not reach a process that is still starting. */
    let launch: Promise<void> = Promise.resolve();
    function ensureProcess(t: Turn): Promise<void> {
      const run = launch.then(() => (abandoned(t) ? undefined : startProcess(t)));
      launch = run.catch(() => {});
      return run;
    }

    /** Throws when the agent could reach something that is excluded or locked. */
    function assertProtected(): void {
      if (exclusion.isExcluded('')) throw new Error('This vault is encrypted or excluded as a whole, so the agent cannot work in it.');
      if (linksUnknown && exclusion.active()) throw new Error(LINKS_UNKNOWN);
      // Without rules every path goes through the policy, which follows links itself.
      if (PROVIDERS[deps.provider()].exclusions !== 'rules') return;
      const { excluded, trash } = exclusion.unprotected();
      // The policy denies the trash under every name and the CLI resolves links before its own rule for it,
      // so a link into it stops only a vault that has something else to protect.
      const [alias] = exclusion.active() ? [...excluded, ...trash] : excluded;
      if (alias !== undefined) throw new Error(`The agent cannot protect "${alias}", a link to an excluded folder. Rename or remove the link.`);
    }

    /** A rename outside the app leaves the new name unprotected, so a name that is gone stops the turn. */
    async function assertExclusionsExist(): Promise<void> {
      const [entry] = await missingEntries(app, deps.consent.consent().exclude);
      if (entry === undefined) return;
      throw new Error(`The excluded path "${entry}" no longer exists. If it was renamed, the new name is not protected. Update the list in Settings, Agent.`);
    }

    /** Equal while the same is excluded and locked. Reactive. */
    const protection = createMemo(() => JSON.stringify(exclusion.policy()));

    async function startProcess(t: Turn): Promise<void> {
      assertProtected();
      const chosen = deps.consent.consent();
      const guarded = protection();
      const provider = deps.provider();
      const opts = await startOptions(provider);
      const key = JSON.stringify(opts);
      if (ending) await ending;
      if (alive && key === liveKey) return;
      if (alive) await endProcess();
      if (abandoned(t)) return;
      // The options must hold what the user chose last.
      if (deps.consent.consent() !== chosen || protection() !== guarded || deps.provider() !== provider) return startProcess(t);
      alive = true;
      liveKey = key;
      cliRoot = null;
      const scope = approvalScope(chosen, provider);
      // What the user allowed after a change was still meant for the process from before it.
      if (scope !== liveScope) forgetApprovals();
      liveScope = scope;
      liveProvider = provider;
      if (cliSessionId === null) sessionProvider = liveProvider;
      resuming = cliSessionId !== null && sessionProvider === liveProvider && !t.fresh;
      initSeen = false;
      adopted = false;
      liveReadOnly = opts.readOnly;
      liveSandbox = opts.sandboxShell;
      outdated = false;
      liveShell = opts.allowShell && !opts.readOnly;
      generation++;
      startNotices.forEach((text) => notice(text));
      startNotices = [];
      try {
        await transport.start({ ...opts, resume: resuming ? (cliSessionId ?? undefined) : undefined });
      } catch (err) {
        alive = false;
        throw err;
      }
      if (disposed) transport.stop();
      else if (alive) request({ subtype: 'initialize', hooks: null });
    }

    function onExit(exit: AgentExit): void {
      alive = false;
      generation++;
      clearTimeout(idleTimer);
      if (endingDone) return endingDone();
      if (!turn) return;
      if (lostConversation(turn, exit.stderr, true)) return void startOver(turn);
      if (!turn.stopped) {
        const tail = exit.stderr.trim().split('\n').map(withoutPrefix).join('\n');
        notice(`The agent process ended unexpectedly (code ${exit.code ?? exit.signal ?? 'unknown'}).${tail ? `\n${tail}` : ''}`, 'error');
      }
      endTurn(turn);
    }

    /**
     * True when a resumed process failed because the CLI no longer has the conversation: it removes
     * its transcripts after a while. Claude Code can also exit without a word about it, before it reports its
     * start. Any other error keeps the conversation, because starting over would give up its context.
     */
    const lostConversation = (t: Turn, errors: string, exited = false) =>
      resuming && !t.stopped && t.text !== null && (errors.includes(LOST_CONVERSATION) || (exited && !initSeen && liveProvider === 'claude'));

    const withoutPrefix = (line: string) => (line.startsWith(WARNING_PREFIX) ? line.slice(WARNING_PREFIX.length) : line);

    function onStderrLine(line: string): void {
      if (!line.startsWith(WARNING_PREFIX)) return;
      const text = withoutPrefix(line).trim().slice(0, WARNING_LIMIT);
      if (turn && warned.turn !== turn) warned = { turn, count: 0 };
      if (!text || warned.count >= MAX_WARNINGS) return;
      warned.count++;
      notice(text);
      // The end of a running turn saves it.
      if (!turn) saveChanged();
    }

    /** Sends the turn's message again, to a process that knows nothing of the conversation. That one is not resumed, so this happens once. */
    async function startOver(t: Turn): Promise<void> {
      t.fresh = true;
      t.written = false;
      t.attempt++;
      setPhase('Starting');
      setStatus('starting');
      try {
        if (alive) await endProcess();
        await deliver(t);
      } catch {
        // `deliver` ended the turn with a notice.
      }
    }

    // --- turns ---

    /** Files the turns from this checkpoint on changed. Anything else that differs is the user's own work. */
    function changedSince(checkpoint: string): string[] {
      const start = items.findIndex((i) => (i.kind === 'user' && i.checkpoint === checkpoint) || (i.kind === 'changes' && i.from === checkpoint));
      const later = start < 0 ? [] : items.slice(start);
      return [...new Set(later.flatMap((i) => (i.kind === 'changes' ? i.files.map((f) => f.path) : [])))];
    }

    async function takeSnapshot(): Promise<string | null> {
      try {
        return (await checkpoints?.snapshot(exclusion.paths(), exclusion.policy())) ?? null;
      } catch (err) {
        checkpointFailed(err);
        return null;
      }
    }

    function checkpointFailed(err: unknown): void {
      if (checkpointErrors.has(errorText(err))) return;
      checkpointErrors.add(errorText(err));
      notice(`A file checkpoint failed, so some changes cannot be listed or reverted: ${errorText(err)}`);
    }

    /** The provider's own word for a stopped turn stands in the transcript. */
    function saidInterrupted(): boolean {
      const last = items.findLast((i) => i.kind === 'assistant' || i.kind === 'user');
      return last?.kind === 'assistant' && last.text.trimStart().startsWith('[Request interrupted');
    }

    function endTurn(t: Turn): void {
      if (turn !== t) return;
      turn = null;
      clearTimeout(watchdog);
      for (const toolId of [...pending.keys()]) abandonPending(toolId);
      approvedWrites.clear();
      streams = [];
      newBlock = true;
      batch(() => {
        setItems(produce((list) => list.forEach(settleItem)));
        setWaiting(0);
        setStatus('idle');
        if (t.stopReason) notice(t.stopReason);
        else if (t.stopped && t.written && !saidInterrupted()) notice('Stopped.');
      });
      if (alive && !disposed) {
        if (outdated) void endProcess();
        else idleTimer = setTimeout(() => void endProcess(), IDLE_PROCESS_MS);
      }
      // The user can send again before the comparison is done; the item still belongs to this turn.
      closeTurn(t, items.length);
    }

    /** Lists what a turn changed, once `ended` says that its process writes no more. */
    function closeTurn(t: Turn, at: number, ended?: Promise<void>): void {
      const closed = enqueue(async () => {
        try {
          await ended;
          if (t.written) await addChanges(t, at);
        } finally {
          t.logged.end();
          saveChanged();
        }
      });
      closed.catch((err) => console.warn('Listing the changes of an agent turn failed', err));
    }

    async function addChanges(t: Turn, at: number): Promise<void> {
      if (!checkpoints || !t.checkpoint) return;
      const to = await takeSnapshot();
      if (!to || to === t.checkpoint) return;
      try {
        const files = (await checkpoints.changes(t.checkpoint, to)).filter((f) => !isAppState(f.path) && !t.logged.savedNotes.has(f.path));
        if (!files.length) return;
        for (const f of files) changed.add(f.path);
        push({ kind: 'changes', id: crypto.randomUUID(), from: t.checkpoint, to, files, ...(t.logged.overlapped ? { overlapped: true } : {}) }, at);
      } catch (err) {
        checkpointFailed(err);
      }
    }

    /** Tells the exclusion check where the vault's links lead. */
    async function refreshLinks(): Promise<void> {
      try {
        exclusion.setLinks(await deps.paths.symlinks());
        linksUnknown = false;
      } catch (err) {
        linksUnknown = true;
        console.warn('Listing the symbolic links of the vault failed', err);
        // With something excluded the turn is refused, which says it.
        if (linkNoticeShown || disposed || exclusion.active()) return;
        linkNoticeShown = true;
        notice(`The symbolic links in this vault could not be checked, so the agent will not start once a folder is excluded: ${errorText(err)}`);
      }
    }

    /** True when the turn ended before its message reached the CLI. */
    const abandoned = (t: Turn) => disposed || turn !== t;

    async function send(text: string): Promise<void> {
      if (disposed) throw new Error('This conversation is closed.');
      if (status() !== 'idle') throw new Error('The agent is still working on the last message.');
      if (deps.turns.reverting()) throw new Error('Files are being reverted. Send the message again when that is done.');
      clearTimeout(idleTimer);
      const t: Turn = { logged: deps.turns.begin(), checkpoint: null, stopped: false, written: false, attempt: 0, fresh: false, text, message: null };
      turn = t;
      const itemId = crypto.randomUUID();
      batch(() => {
        if (!items.some((i) => i.kind === 'user')) setTitle(text.replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT) || UNTITLED);
        push({ kind: 'user', id: itemId, text, at: Date.now(), checkpoint: null });
        setPhase(checkpoints ? 'Saving a checkpoint' : 'Starting');
        setStatus('starting');
      });
      try {
        // First, because the checkpoint leaves out the excluded files under their linked names too.
        await refreshLinks();
        if (abandoned(t)) return;
        assertProtected();
        await assertExclusionsExist();
        if (abandoned(t)) return;
        t.checkpoint = await enqueue(takeSnapshot);
        if (abandoned(t)) return;
        edit('user', itemId, (u) => void (u.checkpoint = t.checkpoint));
        setPhase('Starting');
      } catch (err) {
        return failTurn(t, err);
      }
      await deliver(t);
    }

    /** Ends a turn whose message did not reach the CLI, and rejects unless the user stopped it. */
    function failTurn(t: Turn, err: unknown): void {
      if (t.stopped || disposed) return;
      // An exit event during the start already ended the turn with its own notice.
      if (turn === t) {
        endTurn(t);
        notice(errorText(err), 'error', true);
      }
      throw err;
    }

    /** Starts the process when needed and sends it the turn's message. */
    async function deliver(t: Turn): Promise<void> {
      const { attempt } = t;
      const replaced = () => t.attempt !== attempt;
      try {
        await ensureProcess(t);
        if (abandoned(t) || replaced()) return;
        const note = restored.size
          ? `[Tessera: the user restored these files to an earlier state, so your earlier edits to them are gone: ${[...restored].join(', ')}]\n`
          : '';
        t.message ??= note + t.text;
        // Set first, because a process can die on this message before the call returns.
        t.written = true;
        transport.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t.message }] }, parent_tool_use_id: null, session_id: '' });
        restored.clear();
      } catch (err) {
        if (replaced()) return;
        t.written = false;
        return failTurn(t, err);
      }
      if (replaced()) return;
      setPhase('Thinking');
      // A process that died on this message has already ended the turn.
      if (turn === t && status() === 'starting') setStatus('running');
    }

    /** `reason` stands in the transcript when the app stops the turn and not the user. */
    function stop(reason?: string): void {
      const t = turn;
      if (!t || (status() !== 'starting' && status() !== 'running')) return;
      t.stopped = true;
      t.stopReason = reason;
      if (!t.written) {
        // The CLI knows nothing of this turn, so nothing will confirm its end.
        endTurn(t);
        if (!reason) notice('Stopped.');
        return;
      }
      setStatus('stopping');
      for (const toolId of [...pending.keys()]) denyPending(toolId, reason ?? STOPPED);
      request({ subtype: 'interrupt' });
      watchdog = setTimeout(() => {
        if (status() === 'stopping') transport.stop();
      }, deps.stopTimeoutMs ?? STOP_TIMEOUT_MS);
    }

    /** Ends the live process now or after its turn. The next message starts one with the settings of then. */
    function replaceProcess(): void {
      outdated = true;
      if (!turn) void endProcess();
    }

    /** True when a change takes something away that the live process uses without asking. */
    function escapes(now: AgentConsent, before: AgentConsent): boolean {
      const { asksFirst } = PROVIDERS[liveProvider];
      const shellOff = before.allowShell && before.mode !== 'read-only' && (!now.allowShell || now.mode === 'read-only');
      return (shellOff && !asksFirst.shell) || (before.allowWeb && !now.allowWeb && !asksFirst.web);
    }
    createComputed(
      on([deps.consent.consent, deps.provider], ([now, provider], before) => {
        if (!before) return;
        if (approvalScope(now, provider) !== approvalScope(...before)) forgetApprovals();
        // A process that may run commands keeps a second Grok out of the vault, so it goes once they are off.
        if (alive && liveShell && (!now.allowShell || now.mode === 'read-only')) replaceProcess();
        if (alive && escapes(now, before[0])) stop(SETTING_CHANGED);
      }),
    );
    createComputed(
      on(
        protection,
        () => {
          if (!alive || PROVIDERS[liveProvider].exclusions !== 'rules') return;
          replaceProcess();
          stop(SETTING_CHANGED);
        },
        { defer: true },
      ),
    );

    const offMessage = transport.onMessage((m) => {
      if (disposed) return;
      try {
        batch(() => onMessage(m));
      } catch (err) {
        console.warn('Ignored an agent message', m.type, err);
      }
    });
    const offStderr = transport.onStderrLine((line) => {
      if (!disposed) onStderrLine(line);
    });
    const offExit = transport.onExit((exit) => {
      if (!disposed) onExit(exit);
    });

    const session: AgentSession = {
      id,
      status,
      items,
      usage,
      title,
      activity() {
        switch (status()) {
          case 'idle':
            return '';
          case 'starting':
            return phase();
          case 'stopping':
            return 'Stopping';
          case 'running':
            return waiting() ? 'Waiting for approval' : phase();
        }
      },
      send,
      stop: () => stop(),
      answerApproval(toolId, answer) {
        if (answer === 'deny') return denyPending(toolId, 'The user denied this request.');
        acceptPending(toolId, answer === 'allow-session');
      },
      async restore(checkpoint, paths) {
        if (!checkpoints) throw new Error('File checkpoints are not available.');
        const run = async () => {
          // A CLI can start a turn on its own while this waits for earlier work.
          deps.turns.assertIdle();
          const wanted = paths ?? changedSince(checkpoint);
          let done: string[] = [];
          try {
            if (wanted.length) done = await checkpoints.restore(checkpoint, wanted);
          } catch (err) {
            notice(`The files could not be reverted: ${errorText(err)}`, 'error');
            saveChanged();
            return done;
          }
          for (const p of done) restored.add(p);
          notice(`Reverted ${plural(done.length, 'file')}.`);
          saveChanged();
          return done;
        };
        return deps.turns.revert(() => enqueue(run));
      },
      noteRestored(paths) {
        for (const p of paths) restored.add(p);
        saveChanged();
      },
      addNotice(text) {
        notice(text);
        saveChanged();
      },
      wasRead(path, line) {
        const p = normalizePath(path);
        return reads.some((r) => r.path === p && (line === undefined || (line >= (r.from ?? 1) && line <= (r.to ?? Infinity))));
      },
      snapshot: () =>
        JSON.parse(
          JSON.stringify({ id, cliSessionId, provider: sessionProvider, title: title(), createdAt, updatedAt, model: deps.models[sessionProvider] ?? '', items: unwrap(items), reads, changed: [...changed], restoredPending: [...restored] } satisfies SessionSnapshot),
        ) as SessionSnapshot,
      settled: () => work.then(() => {}),
      dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(watchdog);
        clearTimeout(idleTimer);
        const t = turn;
        if (t?.written) closeTurn(t, items.length, alive ? processEnd() : undefined);
        else t?.logged.end();
        transport.stop();
        offMessage();
        offStderr();
        offExit();
        endingDone?.();
        disposeRoot();
      },
    };
    return session;
  });
}
