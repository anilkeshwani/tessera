import type { Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { TurnLog } from './turns';
import { type AgentCliInfo, type AgentEffort, type AgentFileChange, type AgentProvider, type AgentStartOptions, MCP_SERVER } from '@/platform/agentNative';

/**
 * Contracts between the parts of the agent feature: the transport to the CLI process, the session
 * that speaks the CLI's stream protocol, the vault tools it serves, the permission policy and the
 * per-device consent store. The UI reads `AgentSession` and nothing below it.
 */

// --- transport ---

/** One parsed JSON line of the CLI's stdout. */
export type CliMessage = { type: string; [key: string]: unknown };

export interface AgentExit {
  code: number | null;
  signal: string | null;
  /** The last stderr text, at most a few kilobytes, for the error the user sees. */
  stderr: string;
}

/** A pipe to one CLI process. The Electron implementation wraps `window.tesseraNative.agent`; tests use a fake. */
export interface AgentTransport {
  start(opts: AgentStartOptions): Promise<void>;
  /** Sends one message as a JSON line. Ignored when no process runs. Throws when the line is too long for the main process. */
  send(message: unknown): void;
  /** Ends the process and its children. */
  stop(): void;
  onMessage(cb: (m: CliMessage) => void): () => void;
  /** Each line of stderr while the process runs. `AgentExit.stderr` holds the same text. */
  onStderrLine(cb: (line: string) => void): () => void;
  onExit(cb: (exit: AgentExit) => void): () => void;
}

/** Follows symbolic links for one vault, wrapping `window.tesseraNative.agent`. */
export interface AgentPaths {
  /** Real absolute path of each absolute path, or null when it cannot be resolved. */
  realPaths(paths: string[]): Promise<(string | null)[]>;
  /** Every symbolic link in the vault. `target` is null when it leads outside the vault or nowhere. */
  symlinks(): Promise<VaultLink[]>;
}

export interface VaultLink {
  /** Vault-relative. */
  path: string;
  target: string | null;
}

/** File checkpoints, wrapping `window.tesseraNative.agent.checkpoint` for one vault. */
export interface AgentCheckpoints {
  /** `exclude` lists paths left out. A changed `policy`, or a changed `exclude` without one, makes earlier ids stop resolving. */
  snapshot(exclude: string[], policy?: string[]): Promise<string | null>;
  changes(from: string, to: string): Promise<AgentFileChange[]>;
  read(checkpoint: string, path: string): Promise<{ text: string } | { binary: true } | null>;
  restore(checkpoint: string, paths: string[]): Promise<string[]>;
}

// --- consent: stored per device, never in the vault ---

/**
 * - `ask`: every write and every command asks first.
 * - `accept-edits`: edits to files inside the vault are allowed; commands and anything else ask.
 * - `read-only`: writes and commands are refused without asking.
 */
export type PermissionMode = 'ask' | 'accept-edits' | 'read-only';

/** What the user allowed on this device for this vault. A synced or shared vault cannot change it. */
export interface AgentConsent {
  /** Whose CLI a new conversation starts with: the one chosen last. */
  provider: AgentProvider;
  mode: PermissionMode;
  /** Vault-relative folders and files the agent may not read or change. */
  exclude: string[];
  allowShell: boolean;
  allowWeb: boolean;
  sandboxShell: boolean;
  /** Absolute path of a provider's CLI. One without an entry is found on the PATH. */
  cliPaths: Partial<Record<AgentProvider, string>>;
}

export interface ConsentStore {
  /** False when the device has no usable storage; the defaults then apply and nothing is saved. */
  readonly available: boolean;
  /** Reactive. */
  readonly consent: Accessor<AgentConsent>;
  /** A function gets the stored state, which another window may have changed, and returns null to change nothing. */
  update(patch: Partial<AgentConsent> | ((latest: AgentConsent) => Partial<AgentConsent> | null)): void;
}

/** What the user excluded or locked, under every name a symbolic link gives it. One per vault, shared by its sessions. */
export interface Exclusion {
  isExcluded(path: string): boolean;
  /** Folders and files for `AgentStartOptions.exclude`. Locked notes are missing: the main process denies them by pattern. */
  paths(): string[];
  /** What the user excluded and locked, sorted. Unlike `paths` it does not change with the vault's links. Reactive. */
  policy(): string[];
  /**
   * Links that `paths` cannot hold, because of their name or their number: those to files the user excluded
   * or locked, and those that lead only into the vault's trash.
   */
  unprotected(): { excluded: string[]; trash: string[] };
  /** True when the user excluded or locked anything. The vault's trash, which is always excluded, does not count. */
  active(): boolean;
  /** Whether something the user excluded or locked lies in this folder, or is it. "" is the vault folder. */
  holds(folder: string): boolean;
  /** The last parts of the paths the user excluded or locked, and of links to them, as `foldPath` spells them. */
  names(): readonly string[];
  /** Whether a path below the vault leads to an excluded one for a shell, which goes up with ".." from where a link leads. */
  climbsIntoExcluded(path: string): boolean;
  /** Tells where the vault's symbolic links lead. */
  setLinks(links: readonly VaultLink[]): void;
}

// --- vault tools, served to the CLI as an MCP server ---

export interface ToolContext {
  /** True for a path inside an excluded folder or an encryption lock. Tools must refuse it. */
  isExcluded(path: string): boolean;
  /** Records that the agent was shown lines of a note (one-based, inclusive), for citation checks. Whole note when no range. */
  recordRead(path: string, range?: { from: number; to: number }): void;
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface VaultTool {
  /** Snake case, without the server prefix: "search_notes". */
  name: string;
  description: string;
  /** JSON Schema of the input object. */
  inputSchema: Record<string, unknown>;
  /** A `write` tool changes the vault and goes through the permission policy as an edit. */
  kind: 'read' | 'write';
  /** Vault-relative paths the call would change, for the approval prompt and the policy. Write tools only. */
  targets?(input: Record<string, unknown>, app: App): string[];
  run(app: App, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export { MCP_SERVER };
export const mcpToolName = (name: string) => `mcp__${MCP_SERVER}__${name}`;

// --- permission policy ---

export interface PermissionRequest {
  /** CLI tool name: "Edit", "Bash", "mcp__tessera__rename_note". */
  toolName: string;
  input: Record<string, unknown>;
  /** Where the named files really lead. Without it the policy judges the names alone. */
  real?: RealPaths;
  /** Text of the file before the write. Absent for a file that does not exist, is outside the vault or cannot be read. */
  current?: string;
  /** The same for each file of a `Patch`, by path as the request names it. */
  currents?: ReadonlyMap<string, string>;
}

/** Paths with symbolic links followed, looked up before the policy runs so that it stays pure. */
export interface RealPaths {
  /** The vault folder. */
  root: string | null;
  /** By path as the request names it. A missing or null entry could not be resolved and counts as outside the vault. */
  paths: ReadonlyMap<string, string | null>;
}

export interface PolicyState {
  /** For `VaultTool.targets`. */
  app: App;
  mode: PermissionMode;
  /** Whose CLI asks. Absent means Claude Code. */
  provider?: AgentProvider;
  /** The user's choices at this moment: a running process keeps the tools it was started with. */
  allowShell: boolean;
  allowWeb: boolean;
  /** Absolute vault folder, without a trailing slash. */
  vaultRoot: string;
  isExcluded(vaultPath: string): boolean;
  /** `Exclusion.holds`. */
  holdsExcluded(vaultFolder: string): boolean;
  /** `Exclusion.names`. */
  excludedNames(): readonly string[];
  /** `Exclusion.climbsIntoExcluded`. */
  climbsIntoExcluded(vaultPath: string): boolean;
  /** The process that asks was started with the user's switch for sandboxed commands on. */
  sandboxShell: boolean;
  /** Tools the user allowed for the rest of this conversation. "Bash" and "WebFetch" are never in it: they are allowed by command and by host. */
  sessionAllowed: ReadonlySet<string>;
  /** Exact shell commands the user allowed for the rest of this conversation, each with its folder, by `commandKey`. */
  sessionCommands: ReadonlySet<string>;
  /** Hosts, lower case, that the user allowed `WebFetch` for in this conversation. */
  sessionHosts: ReadonlySet<string>;
  /** Looks up a vault tool by its short name. */
  tool(name: string): VaultTool | undefined;
}

export type PermissionDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; message: string }
  /** `title` is a short sentence for the prompt ("Edit Projects/Plan.md"); `detail` the command or diff text. */
  | ({ kind: 'ask'; title: string; detail?: string; paths: string[] } & ApprovalParts);

export interface ApprovalLine {
  /** A `note` is said about the diff and is no line of the file. */
  kind: 'add' | 'del' | 'context' | 'note';
  text: string;
}

/** One file of a write, as the approval card draws it. */
export interface ApprovalFile {
  /** Absent with `label` when the title of the prompt already names the only file. */
  verb?: 'Create' | 'Edit' | 'Delete' | 'Rename' | 'Replace';
  label?: string;
  lines: ApprovalLine[];
  /** Characters left out of `lines`. */
  more?: number;
}

/** The structured form of `detail`, which stays complete for a card without it. */
export interface ApprovalParts {
  warning?: string;
  files?: ApprovalFile[];
}

// --- session ---

export type SessionStatus =
  /** No process, or a process waiting for the next message. */
  | 'idle'
  | 'starting'
  | 'running'
  /** Stop was requested; the session waits for the CLI to confirm, then for the watchdog to end the process. */
  | 'stopping';

export type ToolStatus = 'running' | 'awaiting-approval' | 'done' | 'error' | 'denied';

export interface PendingApproval extends ApprovalParts {
  title: string;
  detail?: string;
  paths: string[];
  /** Offer to allow the same until the conversation ends: true for tools, hosts and exact commands the policy can remember. */
  canRemember: boolean;
  /** Text for that button when it covers less than the tool ("Always allow example.com"). */
  rememberLabel?: string;
}

export type TranscriptItem =
  | { kind: 'user'; id: string; text: string; at: number; /** Checkpoint taken before this message ran. */ checkpoint: string | null }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  | {
      kind: 'tool';
      /** The CLI's tool use id. */
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: ToolStatus;
      /** Result text, cut to a few thousand characters. */
      result?: string;
      approval?: PendingApproval;
    }
  | { kind: 'changes'; id: string; from: string; to: string; files: AgentFileChange[]; /** Another agent worked during the turn, so some of the changes may be its. */ overlapped?: boolean }
  | { kind: 'notice'; id: string; text: string; level: 'info' | 'error'; /** Offers a button to the agent settings. */ settings?: boolean };

export interface SessionUsage {
  /** Tokens in the context window after the last turn, and the window's size when the CLI reported it. */
  contextTokens: number;
  contextWindow: number | null;
  /** Total cost the CLI reported for this conversation, in US dollars. Null for subscription use without a figure. */
  costUsd: number | null;
}

/** A line range of a note that a tool showed the agent. `from` and `to` are one-based and inclusive; absent means the whole note. */
export interface ReadRecord {
  path: string;
  from?: number;
  to?: number;
}

export type ApprovalAnswer = 'allow' | 'allow-session' | 'deny';

/** Everything saved to continue or show a conversation later. Plain JSON. */
export interface SessionSnapshot {
  /** Tessera's id for the conversation. */
  id: string;
  /** The CLI's session id, once it has started. */
  cliSessionId: string | null;
  /** Whose session `cliSessionId` is. Absent in conversations saved when Claude Code was the only provider. */
  provider?: AgentProvider;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  items: TranscriptItem[];
  reads: ReadRecord[];
  /** Vault-relative paths the agent changed. */
  changed: string[];
  /** Files the user restored that the agent has not been told about yet. */
  restoredPending?: string[];
}

export interface AgentSession {
  readonly id: string;
  /** Reactive. Derived from process events, never set ahead of them. */
  readonly status: Accessor<SessionStatus>;
  /** Reactive store array; items update in place while streaming. */
  readonly items: readonly TranscriptItem[];
  readonly usage: Accessor<SessionUsage>;
  readonly title: Accessor<string>;
  /** Short description of what the agent is doing ("Thinking", "Reading Plan.md"), or "" when idle. */
  readonly activity: Accessor<string>;
  /** Sends a user message, starting or resuming the CLI process when needed. Rejects when the CLI cannot start. */
  send(text: string): Promise<void>;
  /** Asks the CLI to stop the current turn; ends the process if it does not confirm within the watchdog time. */
  stop(): void;
  answerApproval(toolUseId: string, answer: ApprovalAnswer): void;
  /**
   * Puts files back to a checkpoint. With `paths` only those; otherwise the files that this conversation's turns changed since.
   * The agent is told in the next message. Returns the restored paths, none when the checkpoint fails, which adds a notice.
   */
  restore(checkpoint: string, paths?: string[]): Promise<string[]>;
  /** Records that the user changed these files back by hand (a reverted hunk), so the next message tells the agent. */
  noteRestored(paths: string[]): void;
  /** Adds an information line to the transcript. */
  addNotice(text: string): void;
  /** True when a tool showed the agent this note, or these lines of it. */
  wasRead(path: string, line?: number): boolean;
  snapshot(): SessionSnapshot;
  /** Resolves when the work after finished turns is done, such as listing the changed files. Also after `dispose`. */
  settled(): Promise<void>;
  /** Ends the process and releases listeners. */
  dispose(): void;
}

export interface SessionDeps {
  app: App;
  transport: AgentTransport;
  paths: AgentPaths;
  checkpoints: AgentCheckpoints | null;
  consent: ConsentStore;
  /** Whose CLI the next message goes to. Reactive. */
  provider: Accessor<AgentProvider>;
  exclusion: Exclusion;
  turns: TurnLog;
  tools: VaultTool[];
  /** Absolute vault folder. */
  vaultRoot: string;
  vaultId: string;
  models: AgentPrefs['models'];
  effort: AgentEffort | '';
  /** Information lines for the transcript, added once when the first process starts. */
  startNotices?: readonly string[];
  /** Called after each turn and on other changes worth saving. */
  onChange?(session: AgentSession): void;
  /** Milliseconds to wait for the CLI to confirm a stop before ending the process. Default 5000. */
  stopTimeoutMs?: number;
  /** A saved conversation to continue. */
  restore?: SessionSnapshot;
}

/** Vault-synced preferences under the settings key "agent". Nothing here grants the agent anything. */
export interface AgentPrefs {
  /** Model names by provider, because a name belongs to one. The provider's default applies without an entry. */
  models: Partial<Record<AgentProvider, string>>;
  effort: AgentEffort | '';
  /** Save each conversation as a note. */
  saveTranscripts: boolean;
  /** Vault folder for conversation notes. */
  transcriptFolder: string;
}

export const DEFAULT_PREFS: AgentPrefs = { models: {}, effort: '', saveTranscripts: true, transcriptFolder: 'Agent conversations' };

export const DEFAULT_CONSENT: AgentConsent = { provider: 'claude', mode: 'ask', exclude: [], allowShell: false, allowWeb: true, sandboxShell: true, cliPaths: {} };

export type { AgentCliInfo, AgentEffort, AgentFileChange, AgentProvider, AgentStartOptions };
