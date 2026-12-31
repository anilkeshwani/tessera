import { normalizePath } from '@/core/path';
import { MCP_SERVER, type PermissionDecision, type PermissionRequest, type PolicyState, type VaultTool } from './types';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
/** Folders that configure the app, git or the agent itself, so an edit there can widen what runs later. */
const CONFIG_FOLDERS = new Set(['.git', '.obsidian', '.tessera', '.claude', '.trash']);
const WINDOWS_ROOT = /^(?:[a-z]:[\\/]|\\\\)/i;

/**
 * A spelling under which paths compare equal when a case-insensitive disk treats them as one file.
 * Upper case first maps letters such as "ſ" that have no lower-case form of their own.
 */
export function foldPath(path: string): string {
  return normalizePath(path)
    .split('/')
    .map((s) => s.replace(/[. ]+$/, '') || s)
    .join('/')
    .toUpperCase()
    .toLowerCase()
    .normalize('NFC');
}

/** Vault-relative path ("" for the vault folder itself), or null when the path is outside the vault. Lexical: symlinks are not followed. */
export function toVaultPath(absOrRelative: string, vaultRoot: string): string | null {
  // The CLI's file tools expand "~" to the home folder.
  if (/^~/.test(absOrRelative)) return null;
  const windows = WINDOWS_ROOT.test(vaultRoot);
  const split = (p: string) => {
    const out: string[] = [];
    for (const seg of (windows ? p.replace(/\\/g, '/') : p).normalize('NFC').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return out;
  };
  const absolute = absOrRelative.startsWith('/') || (windows && WINDOWS_ROOT.test(absOrRelative));
  const root = split(vaultRoot);
  const target = split(absolute ? absOrRelative : `${vaultRoot}/${absOrRelative}`);
  return root.every((seg, i) => target[i] === seg) ? target.slice(root.length).join('/') : null;
}

/** Whether "Allow for this conversation" has an effect: file edits always follow the mode instead. */
export function canRemember(req: PermissionRequest): boolean {
  if (req.toolName === 'Bash') return !leavesSandbox(req.input);
  return !FILE_TOOLS.has(req.toolName) && !req.toolName.startsWith(MCP_PREFIX);
}

const leavesSandbox = (input: Record<string, unknown>) => input.dangerouslyDisableSandbox === true;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const cut = (s: string, limit = DETAIL_LIMIT) => (s.length > limit ? `${s.slice(0, limit)}\n... (${s.length - limit} more characters)` : s);
const json = (v: unknown) => cut(JSON.stringify(v, null, 2) ?? '');
const deny = (message: string): PermissionDecision => ({ kind: 'deny', message });
const excluded = (path: string) => deny(`"${path}" is excluded from the agent on this device.`);
const READ_ONLY = deny('This conversation is read-only, so the agent cannot change files or run commands.');
const ALLOW: PermissionDecision = { kind: 'allow' };

interface Target {
  /** Vault path, or null when outside. */
  vault: string | null;
  shown: string;
  excluded: boolean;
}

function fileTarget(raw: string, state: PolicyState): Target {
  const vault = toVaultPath(raw, state.vaultRoot);
  if (vault !== null) return { vault, shown: vault, excluded: state.isExcluded(vault) };
  // "/Users/me/VAULT/x" can be a file of "/Users/me/Vault", so an excluded path is refused under any casing of the root.
  const loose = toVaultPath(raw.toLowerCase(), state.vaultRoot.toLowerCase());
  return { vault, shown: raw, excluded: loose !== null && state.isExcluded(loose) };
}

function editTitle(name: string, targets: Target[], exists: (path: string) => boolean): string {
  const [first, second] = targets;
  if (name.startsWith('rename') && second) return `Rename ${first.shown} to ${second.shown}`;
  const creates = name.startsWith('create') || (name === 'Write' && !(first.vault !== null && exists(first.vault)));
  return `${creates ? 'Create' : 'Edit'} ${targets.map((t) => t.shown).join(', ')}`;
}

function editDetail(name: string, input: Record<string, unknown>): string | undefined {
  if (name === 'Edit') {
    const half = DETAIL_LIMIT / 2;
    return `${input.replace_all === true ? 'Every occurrence of:' : 'Old:'}\n${cut(text(input.old_string), half)}\n\nNew:\n${cut(text(input.new_string), half)}`;
  }
  if (name === 'Write' || name === 'create_note') return cut(text(input.content));
  if (name === 'NotebookEdit') return cut(text(input.new_source));
  return name.startsWith('rename') ? undefined : json(input);
}

function decideEdit(name: string, input: Record<string, unknown>, targets: Target[], state: PolicyState, exists: (path: string) => boolean): PermissionDecision {
  const blocked = targets.find((t) => t.excluded);
  if (blocked) return excluded(blocked.shown);
  if (state.mode === 'read-only') return READ_ONLY;
  // A call that names no target cannot be judged, so the user sees it.
  if (!targets.length) return { kind: 'ask', title: `Use ${name}`, detail: json(input), paths: [] };
  const sensitive = targets.some((t) => t.vault === null || CONFIG_FOLDERS.has(foldPath(t.vault).split('/')[0]));
  if (state.mode === 'accept-edits' && !sensitive) return ALLOW;
  return { kind: 'ask', title: editTitle(name, targets, exists), detail: editDetail(name, input), paths: targets.map((t) => t.shown) };
}

function decideVaultTool(tool: VaultTool, input: Record<string, unknown>, state: PolicyState, exists: (path: string) => boolean): PermissionDecision {
  if (tool.kind === 'read') return ALLOW;
  const targets = (tool.targets?.(input) ?? []).map((p): Target => {
    const vault = normalizePath(p);
    return { vault, shown: vault, excluded: state.isExcluded(vault) };
  });
  return decideEdit(tool.name, input, targets, state, exists);
}

/** `exists` only words the prompt: a `Write` to an existing file is shown as an edit. */
export function decide(req: PermissionRequest, state: PolicyState, exists: (path: string) => boolean = () => false): PermissionDecision {
  const { toolName, input } = req;
  if (toolName.startsWith(MCP_PREFIX)) {
    const tool = state.tool(toolName.slice(MCP_PREFIX.length));
    return tool ? decideVaultTool(tool, input, state, exists) : deny(`Unknown tool "${toolName}".`);
  }

  if (FILE_TOOLS.has(toolName)) {
    const raw = text(input.file_path) || text(input.notebook_path);
    if (!raw) return deny('The call names no file.');
    const target = fileTarget(raw, state);
    if (toolName !== 'Read') return decideEdit(toolName, input, [target], state, exists);
    if (target.excluded) return excluded(target.shown);
    return target.vault !== null ? ALLOW : { kind: 'ask', title: `Read ${raw} outside the vault`, paths: [raw] };
  }

  if (toolName === 'Bash') {
    if (state.mode === 'read-only') return READ_ONLY;
    const command = text(input.command);
    if (!command) return deny('The call has no command.');
    // The user allowed the command inside the sandbox, so the same text outside it asks again.
    if (leavesSandbox(input)) return { kind: 'ask', title: 'Run a command outside the sandbox', detail: command, paths: [] };
    return state.sessionCommands.has(command) ? ALLOW : { kind: 'ask', title: 'Run a command', detail: command, paths: [] };
  }

  if (toolName === 'WebSearch') return ALLOW;
  if (toolName === 'WebFetch') {
    return state.sessionAllowed.has(toolName) ? ALLOW : { kind: 'ask', title: 'Fetch a web page', detail: text(input.url), paths: [] };
  }
  if (state.mode === 'read-only') return READ_ONLY;
  return state.sessionAllowed.has(toolName) ? ALLOW : { kind: 'ask', title: `Use ${toolName}`, detail: json(input), paths: [] };
}
