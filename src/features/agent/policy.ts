import { normalizePath } from '@/core/path';
import { MCP_SERVER, type PermissionDecision, type PermissionRequest, type PolicyState, type RealPaths } from './types';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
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

/**
 * A path below a dot folder, or a dot file, at any depth. Those configure the app, git or the agent itself,
 * so an edit there can widen what runs later or, with .gitignore, hide files from the checkpoints.
 */
const isConfig = (vaultPath: string) => vaultPath.split('/').some((s) => s.startsWith('.'));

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
  if (req.toolName === 'WebFetch') return fetchHost(req.input) !== null;
  return !FILE_TOOLS.has(req.toolName) && !req.toolName.startsWith(MCP_PREFIX);
}

/** Button text for "allow and remember" where that covers less than the tool as a whole. */
export function rememberLabel(req: PermissionRequest): string | undefined {
  if (!canRemember(req)) return undefined;
  if (req.toolName === 'Bash') return 'Allow this exact command for this conversation';
  return req.toolName === 'WebFetch' ? `Allow ${fetchHost(req.input)} for this conversation` : undefined;
}

/** Host and port a `WebFetch` goes to, or null when its URL cannot be parsed. */
export function fetchHost(input: Record<string, unknown>): string | null {
  try {
    return new URL(text(input.url)).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * The files a request names, as the keys of `RealPaths.paths`: the path as given for a file tool and
 * vault paths for a vault write tool. Empty for a tool the policy does not judge by path.
 */
export function requestPaths({ toolName, input }: PermissionRequest, state: Pick<PolicyState, 'tool' | 'app'>): string[] {
  if (FILE_TOOLS.has(toolName)) return [fileArgument(input)].filter(Boolean);
  if (!toolName.startsWith(MCP_PREFIX)) return [];
  const tool = state.tool(toolName.slice(MCP_PREFIX.length));
  return tool?.kind === 'write' ? (tool.targets?.(input, state.app) ?? []).map(normalizePath) : [];
}

/**
 * Absolute form of a path a request names, to look up its real path. ".." is resolved by name, as the CLI
 * does it. Null for "~", which only the CLI expands.
 */
export function absolutePath(path: string, vaultRoot: string): string | null {
  if (path.startsWith('~')) return null;
  const windows = WINDOWS_ROOT.test(vaultRoot);
  const absolute = path.startsWith('/') || (windows && WINDOWS_ROOT.test(path));
  const full = absolute ? path : `${vaultRoot}/${path}`;
  if (windows) return full;
  const out: string[] = [];
  for (const seg of full.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return `/${out.join('/')}`;
}

const leavesSandbox = (input: Record<string, unknown>) => input.dangerouslyDisableSandbox === true;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const fileArgument = (input: Record<string, unknown>) => text(input.file_path) || text(input.notebook_path);
const cut = (s: string, limit = DETAIL_LIMIT) => (s.length > limit ? `${s.slice(0, limit)}\n... (${s.length - limit} more characters)` : s);
const json = (v: unknown) => cut(JSON.stringify(v, null, 2) ?? '');
const deny = (message: string): PermissionDecision => ({ kind: 'deny', message });
const excluded = (path: string) => deny(`"${path}" is excluded from the agent on this device.`);
const READ_ONLY = deny('This conversation is read-only, so the agent cannot change files or run commands.');
const ALLOW: PermissionDecision = { kind: 'allow' };

interface Target {
  /** Vault path as named, or null when that is outside. */
  vault: string | null;
  shown: string;
  /** `shown`, with the place it leads to when a symbolic link makes that another one. */
  label: string;
  /** Outside the vault by name or by real path. */
  outside: boolean;
  excluded: boolean;
  config: boolean;
}

interface Place {
  vault: string | null;
  excluded: boolean;
}

function locate(path: string, root: string, state: PolicyState): Place {
  const vault = toVaultPath(path, root);
  if (vault !== null) return { vault, excluded: state.isExcluded(vault) };
  // "/Users/me/VAULT/x" can be a file of "/Users/me/Vault", so an excluded path is refused under any casing of the root.
  const loose = toVaultPath(path.toLowerCase(), root.toLowerCase());
  return { vault, excluded: loose !== null && state.isExcluded(loose) };
}

/** Judges a path both as named and where it really leads, because a link in the vault can point anywhere. */
function toTarget(key: string, state: PolicyState, real: RealPaths | undefined): Target {
  const named = locate(key, state.vaultRoot, state);
  const shown = named.vault ?? key;
  const target: Target = {
    vault: named.vault,
    shown,
    label: shown,
    outside: named.vault === null,
    excluded: named.excluded,
    config: named.vault !== null && isConfig(named.vault),
  };
  if (!real) return target;
  const path = real.paths.get(key) ?? null;
  if (path === null || real.root === null) return { ...target, outside: true };
  const led = locate(path, real.root, state);
  const end = led.vault ?? path;
  return {
    ...target,
    label: foldPath(end) === foldPath(shown) ? shown : `${shown} (leads to ${end})`,
    outside: target.outside || led.vault === null,
    excluded: target.excluded || led.excluded,
    config: target.config || (led.vault !== null && isConfig(led.vault)),
  };
}

function editTitle(name: string, targets: Target[], exists: (path: string) => boolean): string {
  const [first, second] = targets;
  if (name.startsWith('rename') && second) return `Rename ${first.label} to ${second.label}`;
  const creates = name.startsWith('create') || (name === 'Write' && !(first.vault !== null && exists(first.vault)));
  return `${creates ? 'Create' : 'Edit'} ${targets.map((t) => t.label).join(', ')}`;
}

function editDetail(name: string, input: Record<string, unknown>): string | undefined {
  if (name === 'Edit') {
    const half = DETAIL_LIMIT / 2;
    return `${input.replace_all === true ? 'Every occurrence of:' : 'Old:'}\n${cut(text(input.old_string), half)}\n\nNew:\n${cut(text(input.new_string), half)}`;
  }
  if (name === 'Write' || name === 'create_note') return cut(text(input.content));
  if (name === 'NotebookEdit') return cut(text(input.new_source));
  return name.startsWith('rename') ? 'Links to it in other notes are updated.' : json(input);
}

function decideEdit(name: string, input: Record<string, unknown>, targets: Target[], state: PolicyState, exists: (path: string) => boolean): PermissionDecision {
  const blocked = targets.find((t) => t.excluded);
  if (blocked) return excluded(blocked.shown);
  if (state.mode === 'read-only') return READ_ONLY;
  // A call that names no target cannot be judged, so the user sees it.
  if (!targets.length) return { kind: 'ask', title: `Use ${name}`, detail: json(input), paths: [] };
  const sensitive = targets.some((t) => t.outside || t.config);
  if (state.mode === 'accept-edits' && !sensitive) return ALLOW;
  return { kind: 'ask', title: editTitle(name, targets, exists), detail: editDetail(name, input), paths: targets.map((t) => t.shown) };
}

/** `exists` only words the prompt: a `Write` to an existing file is shown as an edit. */
export function decide(req: PermissionRequest, state: PolicyState, exists: (path: string) => boolean = () => false): PermissionDecision {
  const { toolName, input, real } = req;
  const targets = requestPaths(req, state).map((p) => toTarget(p, state, real));
  if (toolName.startsWith(MCP_PREFIX)) {
    const tool = state.tool(toolName.slice(MCP_PREFIX.length));
    if (!tool) return deny(`Unknown tool "${toolName}".`);
    return tool.kind === 'read' ? ALLOW : decideEdit(tool.name, input, targets, state, exists);
  }

  if (FILE_TOOLS.has(toolName)) {
    if (!targets.length) return deny('The call names no file.');
    if (toolName !== 'Read') return decideEdit(toolName, input, targets, state, exists);
    const [target] = targets;
    if (target.excluded) return excluded(target.shown);
    return target.outside ? { kind: 'ask', title: `Read ${target.label} outside the vault`, paths: [target.shown] } : ALLOW;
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
    const host = fetchHost(input);
    if (host !== null && state.sessionHosts.has(host)) return ALLOW;
    return { kind: 'ask', title: host === null ? 'Fetch a web page' : `Fetch a page from ${host}`, detail: text(input.url), paths: [] };
  }
  if (state.mode === 'read-only') return READ_ONLY;
  return state.sessionAllowed.has(toolName) ? ALLOW : { kind: 'ask', title: `Use ${toolName}`, detail: json(input), paths: [] };
}
