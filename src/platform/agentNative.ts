/**
 * The agent part of `window.tesseraNative`: the Electron main process runs a provider's CLI for a
 * window and keeps file checkpoints. The renderer never passes a command line; the main process builds
 * it from these typed options and refuses anything that does not validate.
 */

/** Name of the app's MCP server. A CLI shows its tools as `mcp__tessera__<name>`. */
export const MCP_SERVER = 'tessera';

export type AgentEffort = 'low' | 'medium' | 'high';

/** Model names both the settings and the main process accept. No leading dash, so a name can never read as a flag. */
export const isAgentModel = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._[\]][A-Za-z0-9._[\]-]{0,79}$/.test(v);

export const isAgentEffort = (v: unknown): v is AgentEffort => v === 'low' || v === 'medium' || v === 'high';

/** `codex-api` is the Codex CLI with the API-key login in `~/.codex-api`. */
export type AgentProvider = 'claude' | 'codex' | 'codex-api' | 'grok';

/** Names shown to the user, in the order of the provider choice. */
export const AGENT_PROVIDER_NAMES: Record<AgentProvider, string> = { claude: 'Claude Code', codex: 'Codex', 'codex-api': 'Codex (API key)', grok: 'Grok' };

export const isAgentProvider = (v: unknown): v is AgentProvider => typeof v === 'string' && Object.hasOwn(AGENT_PROVIDER_NAMES, v);

/** Refusal of a provider that can read excluded files, said by the renderer and enforced by the main process. */
export const exclusionRefusal = (provider: AgentProvider) =>
  `${AGENT_PROVIDER_NAMES[provider]} cannot be kept out of excluded or locked folders. Use Claude Code for this vault, or remove the exclusions.`;

export interface AgentStartOptions {
  vaultId: string;
  /** Whose CLI to run. Absent means `claude`. */
  provider?: AgentProvider;
  /** Model alias or full name, such as "sonnet" or "claude-fable-5-2". Empty means the CLI's default. */
  model?: string;
  effort?: AgentEffort;
  /** Session id of an earlier conversation to continue. */
  resume?: string;
  /** Vault-relative files and folders the agent may not read or write. */
  exclude: string[];
  /** Offer the Bash tool. When false the agent has only file tools and the vault tools. */
  allowShell: boolean;
  /** Offer WebSearch and WebFetch. */
  allowWeb: boolean;
  /** Offer only tools that cannot change anything: no Edit, Write or Bash, whatever `allowShell` says. */
  readOnly: boolean;
  /** Run shell commands in the CLI's sandbox, confined to the vault, when the platform has one. */
  sandboxShell: boolean;
  /** Text appended to the CLI's system prompt. At most 32,000 characters. */
  systemPrompt: string;
  /** Absolute path of the provider's CLI, when the user set one. Otherwise the main process finds it. */
  cliPath?: string;
}

export interface AgentCliInfo {
  provider: AgentProvider;
  /** False when the CLI can read excluded files, so it does not start while anything is excluded or locked. */
  protectsExclusions: boolean;
  found: boolean;
  path?: string;
  version?: string;
  /** A usable `git` exists, so checkpoints work. */
  git: boolean;
  /** The platform can sandbox shell commands (macOS always; Linux when bubblewrap and socat exist). */
  sandbox: boolean;
  /** Why the CLI was not found or did not run. */
  error?: string;
}

export type AgentProcessEvent =
  /** Complete lines, in order. Each is one JSON message in the stream-json dialect of Claude Code, whatever the provider. */
  | { type: 'lines'; id: number; lines: string[] }
  | { type: 'stderr'; id: number; text: string }
  | { type: 'exit'; id: number; code: number | null; signal: string | null };

/** One file of a `Patch` call, the form in which the translators pass on edits of several files. Paths are absolute. */
export interface PatchChange {
  path: string;
  kind: 'add' | 'update' | 'delete' | 'move';
  /** Set for a move. */
  moveTo?: string;
  /** Unified diff hunks, without file headers. */
  diff?: string;
  /** The complete new text. */
  content?: string;
}

export type AgentChangeStatus = 'added' | 'modified' | 'deleted';

export interface AgentFileChange {
  /** Vault-relative path. */
  path: string;
  status: AgentChangeStatus;
  binary: boolean;
  /** Line counts, 0 for binary files. */
  added: number;
  removed: number;
}

/** A file as a checkpoint holds it: text, or a marker for a file that is binary or over the text limit. */
export type AgentCheckpointFile = { text: string } | { binary: true } | null;

export interface NativeAgent {
  /** Finds the provider's CLI (Claude Code when absent) and reports what this computer supports. Never throws. */
  probe(cliPath?: string, provider?: AgentProvider): Promise<AgentCliInfo>;
  /** Starts a CLI process for this window under the caller's id. Rejects when it cannot start. */
  start(id: number, opts: AgentStartOptions): Promise<void>;
  /** Writes one JSON line to the process's stdin. */
  write(id: number, line: string): void;
  /** Ends the process and its children: SIGTERM to the group, SIGKILL after two seconds. */
  stop(id: number): void;
  onEvent(cb: (ev: AgentProcessEvent) => void): () => void;
  /**
   * Where absolute paths really lead once symbolic links are followed. For a file that does not exist
   * yet, the real path of its deepest existing folder plus the rest. Null when a path cannot be resolved.
   */
  realPaths(vaultId: string, paths: string[]): Promise<(string | null)[]>;
  /**
   * Every symbolic link inside the vault: `path` is vault-relative, `target` the vault-relative path it
   * leads to, or null when it leads outside the vault or nowhere.
   */
  symlinks(vaultId: string): Promise<{ path: string; target: string | null }[]>;
  checkpoint: {
    /**
     * Records the vault's files and returns an id for that state, or null when checkpoints are unavailable.
     * `exclude` lists vault-relative files and folders left out of the checkpoint. `policy` is the
     * durable part of the exclusions (what the user excluded or locked); earlier checkpoints are
     * discarded when it changes, or when `exclude` changes if no `policy` is given. Ids also stop
     * resolving after 30 days.
     */
    snapshot(vaultId: string, exclude?: string[], policy?: string[]): Promise<string | null>;
    /** Files that differ between two checkpoints. */
    changes(vaultId: string, from: string, to: string): Promise<AgentFileChange[]>;
    /** One file's content in a checkpoint. Null when the checkpoint has no such file. */
    read(vaultId: string, checkpoint: string, path: string): Promise<AgentCheckpointFile>;
    /**
     * Puts the given paths back to their state in a checkpoint: writes the stored bytes, or deletes
     * a file the checkpoint does not have. Returns the paths it changed.
     */
    restore(vaultId: string, checkpoint: string, paths: string[]): Promise<string[]>;
  };
}
