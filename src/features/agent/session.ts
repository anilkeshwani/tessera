import { batch, createRoot, createSignal } from 'solid-js';
import { createStore, produce, unwrap } from 'solid-js/store';
import { basename, normalizePath } from '@/core/path';
import { createExclusion } from './consent';
import { createMcpServer } from './mcpServer';
import { canRemember, decide, toVaultPath } from './policy';
import { buildSystemPrompt } from './systemPrompt';
import {
  type AgentExit,
  type AgentSession,
  type AgentStartOptions,
  type CliMessage,
  MCP_SERVER,
  mcpToolName,
  type PermissionDecision,
  type PermissionRequest,
  type PolicyState,
  type ReadRecord,
  type SessionDeps,
  type SessionSnapshot,
  type SessionStatus,
  type SessionUsage,
  type ToolResult,
  type TranscriptItem,
  type VaultTool,
} from './types';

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

type Json = Record<string, unknown>;
type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;

interface Turn {
  checkpoint: string | null;
  stopped: boolean;
  /** The user message reached the CLI, so it will confirm the end of the turn. */
  written: boolean;
}

interface Pending {
  requestId: unknown;
  req: PermissionRequest;
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Json => (isObject(v) ? v : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const blocks = (message: Json): Json[] => (Array.isArray(message.content) ? message.content.filter(isObject) : []);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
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
    const { app, transport, checkpoints } = deps;
    const saved = deps.restore ? (JSON.parse(JSON.stringify(deps.restore)) as SessionSnapshot) : undefined;
    saved?.items.forEach(settleItem);

    const id = saved?.id ?? crypto.randomUUID();
    const createdAt = saved?.createdAt ?? Date.now();
    let updatedAt = saved?.updatedAt ?? createdAt;
    let cliSessionId = saved?.cliSessionId ?? null;
    const reads: ReadRecord[] = saved?.reads ?? [];
    const changed = new Set<string>(saved?.changed);

    const [items, setItems] = createStore<TranscriptItem[]>(saved?.items ?? []);
    const [status, setStatus] = createSignal<SessionStatus>('idle');
    const [usage, setUsage] = createSignal<SessionUsage>({ contextTokens: 0, contextWindow: null, costUsd: null });
    const [title, setTitle] = createSignal(saved?.title || UNTITLED);
    /** What a running turn is doing when nothing waits for approval. */
    const [phase, setPhase] = createSignal('Thinking');
    const [waiting, setWaiting] = createSignal(0);

    const exclusion = createExclusion(app, deps.consent);
    const toolsByName = new Map(deps.tools.map((t) => [t.name, t]));
    const sessionAllowed = new Set<string>();
    const sessionCommands = new Set<string>();
    const pending = new Map<string, Pending>();
    /** Restored paths the agent has not been told about. */
    const restored = new Set<string>(saved?.restoredPending);

    let disposed = false;
    let turn: Turn | null = null;
    let model = '';
    /** The vault folder as the live process reports it: the real path when the vault is opened through a symlink. */
    let cliRoot: string | null = null;
    let checkpointNoticeShown = false;

    let alive = false;
    /** Start options of the live process, without `resume`. */
    let liveKey = '';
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
    const notice = (text: string, level: 'info' | 'error' = 'info') => push({ kind: 'notice', id: crypto.randomUUID(), text, level });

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
      mode: deps.consent.consent().mode,
      vaultRoot: deps.vaultRoot,
      isExcluded: exclusion.isExcluded,
      sessionAllowed,
      sessionCommands,
      tool: (name) => toolsByName.get(name),
    });
    function judge({ toolName, input }: PermissionRequest): PermissionDecision {
      const placed = { ...input };
      for (const key of ['file_path', 'notebook_path']) if (typeof input[key] === 'string') placed[key] = underVaultRoot(input[key]);
      return decide({ toolName, input: placed }, policyState(), (p) => !!app.vault.findCaseInsensitive(p));
    }

    /** The user's own CLI settings can allow a tool without asking the app, so a refusal is enforced here too. */
    const guarded = (tool: VaultTool): VaultTool =>
      tool.kind === 'read'
        ? tool
        : {
            ...tool,
            async run(a, input, ctx): Promise<ToolResult> {
              const d = judge({ toolName: mcpToolName(tool.name), input });
              return d.kind === 'deny' ? { text: d.message, isError: true } : tool.run(a, input, ctx);
            },
          };
    const mcp = createMcpServer({
      app,
      tools: deps.tools.map(guarded),
      ctx: { isExcluded: exclusion.isExcluded, recordRead },
      version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0',
    });

    const respond = (requestId: unknown, response: Json) =>
      transport.send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    const request = (body: Json) => transport.send({ type: 'control_request', request_id: crypto.randomUUID(), request: body });
    const refuse = (requestId: unknown, message: string) => respond(requestId, { behavior: 'deny', message });

    function dropPending(toolId: string): Pending | undefined {
      const p = pending.get(toolId);
      pending.delete(toolId);
      setWaiting(pending.size);
      return p;
    }

    function denyPending(toolId: string, message: string): void {
      const p = dropPending(toolId);
      if (!p) return;
      edit('tool', toolId, (t) => {
        t.status = 'denied';
        t.result = message;
        delete t.approval;
      });
      refuse(p.requestId, message);
    }

    function upsertTool(toolId: string, name: string, input: Json): void {
      if (!findTool(toolId)) push({ kind: 'tool', id: toolId, name, input, status: 'running' });
    }

    function onPermissionRequest(requestId: unknown, r: Json): void {
      const req: PermissionRequest = { toolName: str(r.tool_name), input: obj(r.input) };
      const toolId = str(r.tool_use_id) || str(requestId) || crypto.randomUUID();
      if (status() === 'stopping') return refuse(requestId, 'The user stopped the turn.');
      const d = judge(req);
      if (d.kind === 'allow') return respond(requestId, { behavior: 'allow', updatedInput: req.input });
      batch(() => {
        upsertTool(toolId, req.toolName, req.input);
        if (d.kind === 'deny') {
          edit('tool', toolId, (t) => {
            t.status = 'denied';
            t.result = d.message;
          });
          return refuse(requestId, d.message);
        }
        pending.set(toolId, { requestId, req });
        setWaiting(pending.size);
        edit('tool', toolId, (t) => {
          t.status = 'awaiting-approval';
          t.approval = { title: d.title, detail: d.detail, paths: d.paths, canRemember: canRemember(req) };
        });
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
        dropPending(toolId);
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
      const file = basename(str(input.file_path) || str(input.notebook_path) || str(input.path) || str(input.from));
      if (short === 'Bash') return 'Running a command';
      if (/^(Grep|Glob|search_|find_|list_)/.test(short)) return 'Searching notes';
      if (file && /^(Read$|read_)/.test(short)) return `Reading ${file}`;
      if (file && (/^(Edit|Write|NotebookEdit)$/.test(short) || toolsByName.get(short)?.kind === 'write')) return `Editing ${file}`;
      return `Using ${short}`;
    }

    function onSystem(m: CliMessage): void {
      if (m.subtype === 'init') {
        if (str(m.session_id)) cliSessionId = str(m.session_id);
        model = str(m.model);
        // Only the first report: a shell command can change the folder later.
        cliRoot ??= str(m.cwd) || null;
        // The CLI starts a turn on its own when a background command finishes.
        if (!turn && alive && !ending) {
          const t: Turn = { checkpoint: null, stopped: false, written: true };
          turn = t;
          clearTimeout(idleTimer);
          setPhase('Thinking');
          setStatus('running');
          void enqueue(takeSnapshot).then((c) => (t.checkpoint = c));
        }
      } else if (m.subtype === 'permission_denied') {
        dropPending(str(m.tool_use_id));
        edit('tool', str(m.tool_use_id), (t) => {
          t.status = 'denied';
          delete t.approval;
        });
        updateToolPhase();
      } else if (m.subtype === 'compact_boundary') {
        notice('The conversation was compacted to free up context.');
      } else if (m.subtype === 'api_retry') {
        setPhase('Retrying');
      }
    }

    function onResult(m: CliMessage): void {
      const models = obj(m.modelUsage);
      const windows = Object.values(models).map((x) => num(obj(x).contextWindow));
      const contextWindow = num(obj(models[model]).contextWindow) || Math.max(0, ...windows);
      setUsage((prev) => ({
        ...prev,
        contextWindow: contextWindow || prev.contextWindow,
        costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : prev.costUsd,
      }));
      if (!turn) return;
      if (m.is_error === true && !turn.stopped) notice(str(m.result) || str(m.subtype) || 'The agent reported an error.', 'error');
      endTurn(turn);
    }

    async function onMcpMessage(requestId: unknown, message: unknown): Promise<void> {
      const from = generation;
      const reply = await mcp.handle(message);
      if (from === generation && !disposed) respond(requestId, { mcp_response: reply ?? { jsonrpc: '2.0', result: {}, id: 0 } });
    }

    function onControlRequest(m: CliMessage): void {
      const r = obj(m.request);
      if (r.subtype === 'mcp_message' && r.server_name === MCP_SERVER) {
        onMcpMessage(m.request_id, r.message).catch((err) => console.warn('The agent tool server failed', err));
      } else if (r.subtype === 'can_use_tool') {
        try {
          onPermissionRequest(m.request_id, r);
        } catch (err) {
          refuse(m.request_id, `Tessera could not check this request: ${errorText(err)}`);
        }
      } else {
        respond(m.request_id, {});
      }
    }

    function onMessage(m: CliMessage): void {
      switch (m.type) {
        case 'control_request':
          return onControlRequest(m);
        case 'control_cancel_request': {
          const hit = [...pending].find(([, p]) => p.requestId === m.request_id);
          if (!hit) return;
          dropPending(hit[0]);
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

    async function startOptions(): Promise<AgentStartOptions> {
      const c = deps.consent.consent();
      const exclude = exclusion.paths();
      return {
        vaultId: deps.vaultId,
        model: deps.model || undefined,
        effort: deps.effort || undefined,
        exclude,
        allowShell: c.allowShell,
        allowWeb: c.allowWeb,
        sandboxShell: c.sandboxShell,
        systemPrompt: await buildSystemPrompt(app, exclude),
        cliPath: c.cliPath || undefined,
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

    async function ensureProcess(t: Turn): Promise<void> {
      if (exclusion.isExcluded('')) throw new Error('This vault is encrypted as a whole, so the agent cannot work in it.');
      const opts = await startOptions();
      const key = JSON.stringify(opts);
      if (ending) await ending;
      if (alive && key === liveKey) return;
      if (alive) await endProcess();
      if (t.stopped || disposed) return;
      alive = true;
      liveKey = key;
      cliRoot = null;
      generation++;
      try {
        await transport.start({ ...opts, resume: cliSessionId ?? undefined });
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
      if (!turn.stopped) {
        const tail = exit.stderr.trim();
        notice(`The agent process ended unexpectedly (code ${exit.code ?? exit.signal ?? 'unknown'}).${tail ? `\n${tail}` : ''}`, 'error');
      }
      endTurn(turn);
    }

    // --- turns ---

    async function takeSnapshot(): Promise<string | null> {
      try {
        return (await checkpoints?.snapshot()) ?? null;
      } catch (err) {
        checkpointFailed(err);
        return null;
      }
    }

    function checkpointFailed(err: unknown): void {
      if (checkpointNoticeShown) return;
      checkpointNoticeShown = true;
      notice(`A file checkpoint failed, so some changes cannot be listed or restored: ${errorText(err)}`);
    }

    function endTurn(t: Turn): void {
      if (turn !== t) return;
      turn = null;
      clearTimeout(watchdog);
      pending.clear();
      streams = [];
      newBlock = true;
      batch(() => {
        setItems(produce((list) => list.forEach(settleItem)));
        setWaiting(0);
        setStatus('idle');
      });
      if (alive && !disposed) idleTimer = setTimeout(() => void endProcess(), IDLE_PROCESS_MS);
      // The user can send again before the comparison is done; the item still belongs to this turn.
      const at = items.length;
      void enqueue(async () => {
        if (t.written) await addChanges(t, at);
        saveChanged();
      });
    }

    async function addChanges(t: Turn, at: number): Promise<void> {
      if (!checkpoints || !t.checkpoint) return;
      const to = await takeSnapshot();
      if (!to || to === t.checkpoint) return;
      try {
        const files = (await checkpoints.changes(t.checkpoint, to)).filter((f) => !isAppState(f.path));
        if (!files.length) return;
        for (const f of files) changed.add(f.path);
        push({ kind: 'changes', id: crypto.randomUUID(), from: t.checkpoint, to, files }, at);
      } catch (err) {
        checkpointFailed(err);
      }
    }

    /** True when the turn ended, or was stopped, before the message reached the CLI. */
    function abandoned(t: Turn): boolean {
      if (disposed || turn !== t) return true;
      if (t.stopped) endTurn(t);
      return t.stopped;
    }

    async function send(text: string): Promise<void> {
      if (disposed) throw new Error('This conversation is closed.');
      if (status() !== 'idle') throw new Error('The agent is still working on the last message.');
      clearTimeout(idleTimer);
      const t: Turn = { checkpoint: null, stopped: false, written: false };
      turn = t;
      const itemId = crypto.randomUUID();
      batch(() => {
        if (!items.some((i) => i.kind === 'user')) setTitle(text.replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT) || UNTITLED);
        push({ kind: 'user', id: itemId, text, at: Date.now(), checkpoint: null });
        setStatus('starting');
      });
      try {
        await work;
        t.checkpoint = await takeSnapshot();
        edit('user', itemId, (u) => void (u.checkpoint = t.checkpoint));
        if (abandoned(t)) return;
        await ensureProcess(t);
        if (abandoned(t)) return;
      } catch (err) {
        const reported = turn !== t;
        if (abandoned(t) && (t.stopped || disposed)) return;
        // An exit event during the start already ended the turn with its own notice.
        if (!reported) {
          endTurn(t);
          notice(errorText(err), 'error');
        }
        throw err;
      }
      const note = restored.size
        ? `[Tessera: the user restored these files to an earlier state, so your earlier edits to them are gone: ${[...restored].join(', ')}]\n`
        : '';
      restored.clear();
      t.written = true;
      transport.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: note + text }] }, parent_tool_use_id: null, session_id: '' });
      setPhase('Thinking');
      // A process that died on this message has already ended the turn.
      if (turn === t && status() === 'starting') setStatus('running');
    }

    function stop(): void {
      const t = turn;
      if (!t || (status() !== 'starting' && status() !== 'running')) return;
      t.stopped = true;
      setStatus('stopping');
      for (const toolId of [...pending.keys()]) denyPending(toolId, 'The user stopped the turn.');
      if (t.written) request({ subtype: 'interrupt' });
      watchdog = setTimeout(() => {
        if (status() === 'stopping') transport.stop();
      }, deps.stopTimeoutMs ?? STOP_TIMEOUT_MS);
    }

    const offMessage = transport.onMessage((m) => {
      if (disposed) return;
      try {
        batch(() => onMessage(m));
      } catch (err) {
        console.warn('Ignored an agent message', m.type, err);
      }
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
            return 'Starting';
          case 'stopping':
            return 'Stopping';
          case 'running':
            return waiting() ? 'Waiting for approval' : phase();
        }
      },
      send,
      stop,
      answerApproval(toolId, answer) {
        if (answer === 'deny') return denyPending(toolId, 'The user denied this request.');
        const p = dropPending(toolId);
        if (!p) return;
        if (answer === 'allow-session' && canRemember(p.req)) {
          if (p.req.toolName === 'Bash') sessionCommands.add(str(p.req.input.command));
          else sessionAllowed.add(p.req.toolName);
        }
        edit('tool', toolId, (t) => {
          t.status = 'running';
          delete t.approval;
        });
        updateToolPhase();
        respond(p.requestId, { behavior: 'allow', updatedInput: p.req.input });
      },
      async restore(checkpoint, paths) {
        if (status() !== 'idle') throw new Error('Files cannot be restored while the agent is working.');
        if (!checkpoints) throw new Error('File checkpoints are not available.');
        return enqueue(async () => {
          let wanted = paths;
          if (!wanted) {
            const now = await checkpoints.snapshot();
            if (!now) throw new Error('File checkpoints are not available.');
            wanted = (await checkpoints.changes(checkpoint, now)).map((f) => f.path).filter((p) => !isAppState(p));
          }
          const done = wanted.length ? await checkpoints.restore(checkpoint, wanted) : [];
          for (const p of done) restored.add(p);
          // A message sent meanwhile is already in the transcript, and the restore came before it.
          const last = items.at(-1);
          const at = turn && last?.kind === 'user' ? items.length - 1 : items.length;
          push({ kind: 'notice', id: crypto.randomUUID(), text: `Restored ${plural(done.length, 'file')}.`, level: 'info' }, at);
          saveChanged();
          return done;
        });
      },
      wasRead(path, line) {
        const p = normalizePath(path);
        return reads.some((r) => r.path === p && (line === undefined || (line >= (r.from ?? 1) && line <= (r.to ?? Infinity))));
      },
      snapshot: () =>
        JSON.parse(
          JSON.stringify({ id, cliSessionId, title: title(), createdAt, updatedAt, model: deps.model, items: unwrap(items), reads, changed: [...changed], restoredPending: [...restored] } satisfies SessionSnapshot),
        ) as SessionSnapshot,
      dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(watchdog);
        clearTimeout(idleTimer);
        transport.stop();
        offMessage();
        offExit();
        endingDone?.();
        disposeRoot();
      },
    };
    return session;
  });
}
