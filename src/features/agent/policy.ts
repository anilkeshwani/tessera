import { isMarkdown, normalizePath } from '@/core/path';
import type { AgentProvider, PatchChange } from '@/platform/agentNative';
import { foldCase, namesPath } from './commandPaths';
import { editFiles, patchFile, patchTitle } from './approvalFiles';
import { addedLines, applyDiff, unixLines } from './patchApply';
import { keepsShellOut, PROVIDERS } from './providers';
import { INSTRUCTION_FILES } from './systemPrompt';
import { type AgentConsent, MCP_SERVER, type PermissionDecision, type PermissionRequest, type ApprovalFile, type PolicyState, type RealPaths } from './types';
import { newWebContent, shorten, spacedAddresses, type NewWebContent } from './webContent';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit', 'Delete']);
/** One call that changes several files, as `patchChanges` reads it. */
const PATCH = 'Patch';
/** Requests that a translator could not map to a tool. Two of them can have nothing in common, so none is remembered. */
const UNMAPPED = new Set(['Codex', 'Grok']);
const SHELL_WARNING = 'This command is not kept out of protected folders and files.';
/** Bash and the tools around its background commands. */
const SHELL_TOOLS: readonly string[] = ['Bash', 'BashOutput', 'KillBash', 'KillShell', 'Monitor', 'PowerShell'];
const WEB_TOOLS: readonly string[] = ['WebSearch', 'WebFetch'];
const WINDOWS_ROOT = /^(?:[a-z]:[\\/]|\\\\)/i;

/** A spelling under which paths compare equal when a case-insensitive disk treats them as one file. */
export function foldPath(path: string): string {
  const parts = normalizePath(path).split('/');
  return foldCase(parts.map((s) => s.replace(/[. ]+$/, '') || s).join('/'));
}

/**
 * A path below a dot folder, or a dot file, at any depth. Those configure the app, git or the agent itself,
 * so an edit there can widen what runs later or, with .gitignore, hide files from the checkpoints.
 */
const isConfig = (vaultPath: string) => vaultPath.split('/').some((s) => s.startsWith('.'));

const INSTRUCTIONS = new Set(INSTRUCTION_FILES.map(foldPath));
/** Also the notes that go into the system prompt of every later conversation. */
const isSensitive = (vaultPath: string) => isConfig(vaultPath) || INSTRUCTIONS.has(foldPath(vaultPath));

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

/**
 * True when a file API that normalizes its paths reads this vault path as the same file. On Linux "a\b.md"
 * is one name, which such an API takes for "a/b.md".
 */
export const isPlainPath = (vaultPath: string) =>
  !/[\\\u0000-\u001f\u007f-\u009f]/.test(vaultPath) && (vaultPath === '' || !vaultPath.split('/').some((s) => s === '' || s === '.' || s === '..'));

type Places = Pick<PolicyState, 'vaultRoot' | 'isExcluded'>;
type Rules = Places & Pick<PolicyState, 'provider' | 'sandboxShell'>;

const providerOf = ({ provider }: Pick<PolicyState, 'provider'>): AgentProvider => provider ?? 'claude';
/**
 * Only the user's judgment keeps a shell command out of what is protected. No look at what that is, because every
 * vault can have a trash and encrypted notes.
 */
const shellReaches = (state: Rules) => !keepsShellOut(providerOf(state), state.sandboxShell);

/** Where a command runs, or null for the vault folder. */
function commandFolder({ input, real }: PermissionRequest, state: Places): { label: string; outside: boolean; place: string } | null {
  if (!given(input.cwd)) return null;
  const cwd = text(input.cwd);
  if (!cwd) return { label: json(input.cwd), outside: true, place: '' };
  const { label, outside } = toTarget(cwd, state, real);
  return outside || label ? { label, outside, place: real?.paths.get(cwd) ?? absolutePath(cwd, state.vaultRoot) ?? cwd } : null;
}

/** Under which `PolicyState.sessionCommands` holds a command, or null for one that always asks. */
export function commandKey(req: PermissionRequest, state: Rules): string | null {
  if (leavesSandbox(req.input) || given(req.input.extra) || shellReaches(state)) return null;
  const folder = commandFolder(req, state);
  // No path holds a NUL, so the folder cannot be mistaken for a part of the command.
  return folder?.outside ? null : `${folder?.place ?? ''}\0${text(req.input.command)}`;
}

/** Settings that decide what an approval lets happen. When one changes, nothing remembered from before may count. */
const APPROVAL_SETTINGS = ['mode', 'exclude', 'allowShell', 'allowWeb', 'sandboxShell'] as const satisfies readonly (keyof AgentConsent)[];

/** Equal for two states of the settings under which an approval means the same. */
export const approvalScope = (consent: AgentConsent, provider: AgentProvider): string => JSON.stringify([provider, ...APPROVAL_SETTINGS.map((key) => consent[key])]);

/** Whether allowing until the conversation ends has an effect: file edits always follow the mode instead. */
export function canRemember(req: PermissionRequest, state: Rules): boolean {
  if (req.toolName === 'Bash') return commandKey(req, state) !== null;
  if (req.toolName === 'WebFetch') return fetchHost(req.input) !== null;
  return !FILE_TOOLS.has(req.toolName) && req.toolName !== PATCH && !UNMAPPED.has(req.toolName) && !req.toolName.startsWith(MCP_PREFIX);
}

/** Button text for "allow and remember" where that covers less than the tool as a whole. */
export function rememberLabel(req: PermissionRequest, state: Rules): string | undefined {
  if (!canRemember(req, state)) return undefined;
  if (req.toolName === 'Bash') return 'Always allow this command';
  return req.toolName === 'WebFetch' ? `Always allow ${fetchHost(req.input)}` : undefined;
}

const PATCH_KINDS: readonly PatchChange['kind'][] = ['add', 'update', 'delete', 'move'];

/** The changes of a `Patch` call, or null when any of them cannot be read, because the rest would hide it. */
export function patchChanges(input: Record<string, unknown>): PatchChange[] | null {
  if (!Array.isArray(input.changes) || !input.changes.length) return null;
  const optional = (v: unknown) => v === undefined || v === null || typeof v === 'string';
  const out: PatchChange[] = [];
  for (const raw of input.changes as unknown[]) {
    const c = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const kind = PATCH_KINDS.find((k) => k === c.kind);
    if (!kind || !text(c.path) || ![c.moveTo, c.diff, c.content].every(optional) || (kind === 'move' && !text(c.moveTo))) return null;
    out.push({
      path: text(c.path),
      kind,
      ...(text(c.moveTo) ? { moveTo: text(c.moveTo) } : {}),
      ...(typeof c.diff === 'string' ? { diff: c.diff } : {}),
      ...(typeof c.content === 'string' ? { content: c.content } : {}),
    });
  }
  return out;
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
 * vault paths for a vault write tool. For a command, the folder it names to run in, and for a search the
 * translator could not map, the folder it starts in. Empty for a tool the policy does not judge by path.
 */
export function requestPaths({ toolName, input }: PermissionRequest, state: Pick<PolicyState, 'tool' | 'app'>): string[] {
  if (FILE_TOOLS.has(toolName)) return [fileArgument(input)].filter(Boolean);
  if (toolName === 'Bash') return [text(input.cwd)].filter(Boolean);
  if (UNMAPPED.has(toolName)) return [text(input.folder)].filter(Boolean);
  if (toolName === PATCH) return [...new Set((patchChanges(input) ?? []).flatMap((c) => (c.moveTo ? [c.path, c.moveTo] : [c.path])))];
  if (!toolName.startsWith(MCP_PREFIX)) return [];
  const tool = state.tool(toolName.slice(MCP_PREFIX.length));
  return tool?.kind === 'write' ? (tool.targets?.(input, state.app) ?? []).map(normalizePath) : [];
}

const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'from', 'to'];

/**
 * The input of a write to something excluded without its texts, or null for any other call. A provider can quote the
 * file there, and what is shown is also saved.
 */
export function withoutTexts(req: PermissionRequest, state: PolicyState): Record<string, unknown> | null {
  const { toolName, input, real } = req;
  if (toolName === 'Read' || toolName === 'Bash' || UNMAPPED.has(toolName)) return null;
  if (!requestPaths(req, state).map((p) => toTarget(p, state, real)).some((t) => t.excluded || t.holdsExcluded)) return null;
  if (toolName === PATCH) return { changes: patchChanges(input)!.map(({ path, kind, moveTo }) => ({ path, kind, ...(moveTo === undefined ? {} : { moveTo }) })) };
  return Object.fromEntries(PATH_KEYS.filter((key) => key in input).map((key) => [key, input[key]]));
}

/** A path as a request names it, with the folder it starts from. */
function fullPath(path: string, vaultRoot: string): string {
  const absolute = path.startsWith('/') || (WINDOWS_ROOT.test(vaultRoot) && WINDOWS_ROOT.test(path));
  return absolute ? path : `${vaultRoot}/${path}`;
}

/**
 * Absolute form of a path a request names, to look up its real path. ".." is resolved by name, as the CLI
 * does it. Null for "~", which only the CLI expands.
 */
export function absolutePath(path: string, vaultRoot: string): string | null {
  if (path.startsWith('~')) return null;
  const full = fullPath(path, vaultRoot);
  if (WINDOWS_ROOT.test(vaultRoot)) return full;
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
const given = (v: unknown) => v !== undefined && v !== null && v !== '';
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
  /** An excluded path lies below it. */
  holdsExcluded: boolean;
  /** Always asks, whatever the mode. */
  sensitive: boolean;
  /** Its text cannot be read under this name, so what a write leaves in it is unknown. */
  opaque: boolean;
}

interface Place {
  vault: string | null;
  excluded: boolean;
}

function locate(path: string, root: string, state: Places): Place {
  const vault = toVaultPath(path, root);
  if (vault !== null) return { vault, excluded: state.isExcluded(vault) };
  // "/Users/me/VAULT/x" can be a file of "/Users/me/Vault", so an excluded path is refused under any casing of the root.
  const loose = toVaultPath(path.toLowerCase(), root.toLowerCase());
  return { vault, excluded: loose !== null && state.isExcluded(loose) };
}

/** Judges a path both as named and where it really leads, because a link in the vault can point anywhere. */
function toTarget(key: string, state: Places & Partial<Pick<PolicyState, 'holdsExcluded'>>, real: RealPaths | undefined): Target {
  // A folder above the vault holds everything in it.
  const holds = (vault: string | null, path: string, root: string) => (vault !== null || toVaultPath(root, path) !== null) && !!state.holdsExcluded?.(vault ?? '');
  const named = locate(key, state.vaultRoot, state);
  const shown = named.vault ?? key;
  const target: Target = {
    vault: named.vault,
    shown,
    label: shown,
    outside: named.vault === null,
    excluded: named.excluded,
    holdsExcluded: holds(named.vault, key, state.vaultRoot),
    sensitive: named.vault !== null && isSensitive(named.vault),
    opaque: named.vault !== null && !isPlainPath(named.vault),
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
    holdsExcluded: target.holdsExcluded || holds(led.vault, path, real.root),
    sensitive: target.sensitive || (led.vault !== null && isSensitive(led.vault)),
  };
}

function* stringsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (typeof value === 'object' && value !== null) {
    for (const [key, v] of Object.entries(value)) {
      yield key;
      yield* stringsIn(v);
    }
  }
}

/** The text a write would add. */
function writtenText(name: string, input: Record<string, unknown>): string {
  if (name === 'Edit') return text(input.new_string);
  if (name === 'NotebookEdit') return text(input.new_source);
  if (name === 'Write' || name === 'create_note') return text(input.content);
  return name === 'update_frontmatter' ? [...stringsIn(input.set)].join('\n\n') : '';
}

/**
 * What the file can hold after an `Edit`, or null when that is unknown. Every occurrence is replaced
 * whatever `replace_all` says, because the CLI refuses an ambiguous edit without it.
 */
function editResults(input: Record<string, unknown>, current: string | undefined): string[] | null {
  const [before, old, fresh] = [current ?? '', text(input.old_string), text(input.new_string)].map(unixLines);
  if (!old) return before ? null : [fresh];
  if (!before.includes(old)) return null;
  // The CLI drops trailing spaces of the new text in some files, and the line break after a deleted text.
  const results = new Set([fresh, fresh.replace(/[^\S\n]+$/gm, '')].map((f) => before.split(old).join(f)));
  if (!fresh) results.add(before.split(`${old}\n`).join('').split(old).join(''));
  return [...results];
}

interface WebContent extends NewWebContent {
  /** The resulting file is unknown. */
  unknown: boolean;
}

/** Judges the resulting file where it is known, because an edit can complete an image out of harmless pieces. */
function addedWebContent(name: string, input: Record<string, unknown>, current: string | undefined): WebContent {
  const written = writtenText(name, input);
  const results = name === 'Edit' ? editResults(input, current) : [written];
  const whole = results !== null && name !== 'update_frontmatter';
  const added = newWebContent(results ?? [written], current, { markdown: isMarkdown(fileArgument(input) || text(input.path)), whole });
  const values = name === 'update_frontmatter' ? stringsIn(input.set) : [];
  return {
    ...added,
    addresses: shorten([...spacedAddresses(values, current), ...added.addresses]),
    // The CLI matches text more loosely than this does, so an edit that cannot be replayed here always asks.
    unknown: results === null,
  };
}

/**
 * The texts to judge for one file of a patch, and whether the resulting file is among them. `current` is the
 * text of the file the change names, which for a move is the one that goes away.
 */
function patchTexts({ kind, diff, content, moveTo }: PatchChange, current: string | undefined): { texts: string[]; known: boolean } {
  if (kind === 'delete') return { texts: [], known: true };
  const texts = content === undefined ? [] : [content];
  if (!diff) {
    if (moveTo !== undefined && content === undefined && current !== undefined) return { texts: [current], known: true };
    return { texts, known: content !== undefined };
  }
  const result = current === undefined && kind !== 'add' ? null : applyDiff(diff, current ?? '');
  const added = addedLines(diff);
  // The added lines of a new file are all of it.
  return { texts: [...texts, result ?? added], known: content !== undefined || result !== null || (kind === 'add' && current === undefined && !!added) };
}

function patchedWebContent(changes: PatchChange[], currents: PermissionRequest['currents']): WebContent {
  const parts = changes.map((change) => {
    const { texts, known } = patchTexts(change, currents?.get(change.path));
    const path = change.moveTo ?? change.path;
    return { ...newWebContent(texts, currents?.get(path), { markdown: isMarkdown(path), whole: known }), unknown: !known };
  });
  const all = (key: 'loads' | 'addresses' | 'following') => shorten(parts.flatMap((p) => p[key]));
  return { loads: all('loads'), addresses: all('addresses'), following: all('following'), unknown: parts.some((p) => p.unknown) };
}

function editTitle(name: string, targets: Target[], exists: (path: string) => boolean): string {
  const [first, second] = targets;
  if (name === 'Delete') return `Delete ${first.label}`;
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
  if (name === 'Delete') return undefined;
  return name.startsWith('rename') ? 'Links to it in other notes are updated.' : json(input);
}

interface Write {
  /** Read only for a write that is not refused, because it takes time on a large file. */
  web(): WebContent;
  /** It takes the place of a file that a move would otherwise leave alone, so it always asks. */
  replaces?: boolean;
  title(): string;
  detail(): string | undefined;
  files?(): ApprovalFile[] | undefined;
}

function decideWrite(targets: Target[], state: PolicyState, write: Write): PermissionDecision {
  const blocked = targets.find((t) => t.excluded);
  if (blocked) return excluded(blocked.shown);
  // No write names a folder but one that deletes or moves it, along with everything in it.
  const above = targets.find((t) => t.holdsExcluded);
  if (above) return deny(`"${above.shown || 'The vault'}" holds something that is excluded from the agent on this device.`);
  if (state.mode === 'read-only') return READ_ONLY;
  const { loads, addresses, following, ...web } = write.web();
  const unknown = web.unknown || targets.some((t) => t.opaque);
  const suffix = loads.length
    ? ' (adds content that loads from the web)'
    : addresses.length
      ? ' (adds a web address)'
      : following.length
        ? ' (changes text after a web address)'
        : unknown
          ? ' (result unknown)'
          : '';
  const warnings = [
    loads.length ? `Loads from the web when the note is shown:\n${loads.join('\n')}\n\n` : '',
    addresses.length ? `Adds web addresses:\n${addresses.join('\n')}\n\n` : '',
    following.length ? `Changes text after a web address, which can become part of the address:\n${following.join('\n')}\n\n` : '',
    unknown && !loads.length ? 'The resulting file could not be worked out, so what it will load from the web is unknown.\n\n' : '',
  ].join('');
  // A call that names no target cannot be judged, so the user sees it.
  if (state.mode === 'accept-edits' && !suffix && !write.replaces && targets.length && !targets.some((t) => t.outside || t.sensitive)) return ALLOW;
  const detail = write.detail();
  const files = write.files?.();
  return {
    kind: 'ask',
    title: write.title() + suffix,
    // First, because the cut content below may not reach that far.
    detail: warnings ? warnings + (detail ?? '') : detail,
    paths: targets.map((t) => t.shown),
    ...(files ? { files, ...(warnings ? { warning: warnings.trim() } : {}) } : {}),
  };
}

const decideEdit = (name: string, input: Record<string, unknown>, targets: Target[], state: PolicyState, exists: (path: string) => boolean, current: string | undefined) =>
  decideWrite(targets, state, {
    web: () => addedWebContent(name, input, current),
    title: () => (targets.length ? editTitle(name, targets, exists) : `Use ${name}`),
    detail: () => (targets.length ? editDetail(name, input) : json(input)),
    files: () => (targets.length ? editFiles(name, input) : undefined),
  });

function decidePatch(changes: PatchChange[], state: PolicyState, exists: (path: string) => boolean, { real, currents }: PermissionRequest): PermissionDecision {
  const files = changes.map((change) => ({
    change,
    from: toTarget(change.path, state, real),
    to: change.moveTo === undefined ? undefined : toTarget(change.moveTo, state, real),
  }));
  type File = (typeof files)[number];
  const isThere = (path: string, target: Target) => !!currents?.has(path) || (target.vault !== null && exists(target.vault));
  const replaced = ({ change: c, to: t }: File) => t !== undefined && isThere(c.moveTo!, t);
  // The CLI can call it an addition when the file is there already.
  const replaces = (f: File) => replaced(f) || (f.change.kind === 'add' && isThere(f.change.path, f.from));
  const label = (f: File) => {
    if (!f.to) return f.from.label;
    return replaced(f) ? `${f.to.label} with ${f.from.label}` : `${f.from.label} to ${f.to.label}`;
  };
  const drawn = () => files.map((f) => patchFile(f.change, files.length, label(f), replaces(f)));
  const line = (f: File) => `${replaces(f) ? 'replace' : f.change.kind} ${label(f)}`;
  const list = files.map(line);
  const targets = files.flatMap((f) => (f.to ? [f.from, f.to] : [f.from]));
  // Each change is judged against the text before the call, which is not what a second change of the file finds.
  const repeated = new Set(targets.map((t) => foldPath(t.shown))).size < targets.length;
  const texts = files.flatMap((f) => {
    const shown = f.change.diff || f.change.content;
    return shown ? [`${f.from.label}:\n${shown}`] : [];
  });
  return decideWrite(targets, state, {
    web: () => {
      const web = patchedWebContent(changes, currents);
      return { ...web, unknown: web.unknown || repeated };
    },
    replaces: files.some(replaced),
    title: () => {
      const all = drawn();
      return all.length > 1 ? patchTitle(all.map((f) => f.verb)) : `${all[0].verb} ${all[0].label}`;
    },
    files: drawn,
    detail: () => [list.join('\n'), ...(texts.length ? [cut(texts.join('\n\n'))] : [])].join('\n\n'),
  });
}

/**
 * Refuses a text of a command or of an unmapped call that names an excluded path, under either name of the vault
 * folder. `from` is the folder it starts in and `what` the word for it in the message.
 */
function refuseNaming(command: string, from: string, what: string, state: PolicyState, real: RealPaths | undefined): PermissionDecision | null {
  const roots = [...new Set([state.vaultRoot, ...(real?.root ? [real.root] : [])])];
  const isExcluded = (path: string) =>
    roots.some((root) => locate(path, root, state).excluded || state.climbsIntoExcluded(path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path));
  const found = namesPath(command, fullPath(from, state.vaultRoot), { isExcluded, names: state.excludedNames() });
  if (found === 'named') return deny(`The ${what} names an excluded folder.`);
  return found === 'unchecked' && state.holdsExcluded('') ? deny(`The ${what} is too long or complex to check for excluded folders, so it was refused. Use shorter ones.`) : null;
}

/** The path below a search folder that a glob names before its first wildcard. */
const literalStart = (glob: string) => /^[^*?[{\\]*/.exec(glob)![0];

/** `exists` only words the prompt: a `Write` to an existing file is shown as an edit. */
export function decide(req: PermissionRequest, state: PolicyState, exists: (path: string) => boolean = () => false): PermissionDecision {
  const { toolName, input, real, current } = req;
  const targets = requestPaths(req, state).map((p) => toTarget(p, state, real));
  if (toolName.startsWith(MCP_PREFIX)) {
    const tool = state.tool(toolName.slice(MCP_PREFIX.length));
    if (!tool) return deny(`Unknown tool "${toolName}".`);
    return tool.kind === 'read' ? ALLOW : decideEdit(tool.name, input, targets, state, exists, current);
  }

  if (FILE_TOOLS.has(toolName)) {
    if (!targets.length) return deny('The call names no file.');
    if (toolName !== 'Read') return decideEdit(toolName, input, targets, state, exists, current);
    const [target] = targets;
    if (target.excluded) return excluded(target.shown);
    const start = literalStart(text(input.glob));
    const below = start ? toTarget(`${fileArgument(input)}/${start}`, state, undefined) : undefined;
    if (below?.excluded) return excluded(below.shown);
    // Only a search of a folder comes with a pattern.
    if (given(input.pattern) && target.holdsExcluded) {
      return { kind: 'ask', title: `Search ${target.label || 'the vault'}`, detail: json(input), paths: [target.shown], warning: 'This search starts above your excluded folders.' };
    }
    if (target.outside) return { kind: 'ask', title: `Read ${target.label} outside the vault`, paths: [target.shown] };
    return target.opaque ? { kind: 'ask', title: `Read ${target.label}`, paths: [target.shown] } : ALLOW;
  }

  if (toolName === PATCH) {
    const changes = patchChanges(input);
    return changes ? decidePatch(changes, state, exists, req) : deny('The changes in this call could not be read.');
  }

  if (!state.allowShell && SHELL_TOOLS.includes(toolName)) return deny('The user turned off shell commands for the agent.');
  if (!state.allowWeb && WEB_TOOLS.includes(toolName)) return deny('The user turned off web search and fetch for the agent.');

  if (toolName === 'Bash') {
    if (state.mode === 'read-only') return READ_ONLY;
    const command = text(input.command);
    if (!command) return deny('The call has no command.');
    if (shellReaches(state)) {
      const refused = targets[0]?.excluded ? deny('The command names an excluded folder.') : refuseNaming(command, text(input.cwd), 'command', state, real);
      if (refused) return refused;
    }
    const key = commandKey(req, state);
    if (key !== null && state.sessionCommands.has(key)) return ALLOW;
    const free = leavesSandbox(input) || PROVIDERS[providerOf(state)].shell === 'unsandboxed';
    const folder = commandFolder(req, state);
    const extra = given(input.extra) ? `Also asks for:\n${text(input.extra) || json(input.extra)}\n\n` : '';
    return { kind: 'ask', title: `Run a command${free ? ' outside the sandbox' : ''}${folder ? ` in ${folder.label}` : ''}`, detail: extra + command, paths: [], ...(shellReaches(state) ? { warning: SHELL_WARNING } : {}) };
  }

  if (toolName === 'WebSearch') return ALLOW;
  if (toolName === 'WebFetch') {
    const host = fetchHost(input);
    if (host !== null && state.sessionHosts.has(host)) return ALLOW;
    return { kind: 'ask', title: host === null ? 'Fetch a web page' : `Fetch a page from ${host}`, detail: text(input.url), paths: [] };
  }
  if (state.mode === 'read-only') return READ_ONLY;
  if (!UNMAPPED.has(toolName)) return state.sessionAllowed.has(toolName) ? ALLOW : { kind: 'ask', title: `Use ${toolName}`, detail: json(input), paths: [] };
  const [folder] = targets;
  if (folder?.excluded) return excluded(folder.shown);
  for (const s of stringsIn(input)) {
    const refused = refuseNaming(s, text(input.folder) || text(input.cwd), 'call', state, real);
    if (refused) return refused;
  }
  return { kind: 'ask', title: `Use ${toolName}`, detail: json(input), paths: [], ...(shellReaches(state) ? { warning: 'This call is not kept out of protected folders and files.' } : {}) };
}
