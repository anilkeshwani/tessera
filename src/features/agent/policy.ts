import type { Token } from 'markdown-it';
import { normalizePath } from '@/core/path';
import { getMarkdownIt } from '@/editor/render/markdown';
import { INSTRUCTION_FILES } from './systemPrompt';
import { MCP_SERVER, type PermissionDecision, type PermissionRequest, type PolicyState, type RealPaths } from './types';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
const MAX_EXCERPTS = 5;
const EXCERPT_LIMIT = 200;
/** Longest link target looked at. */
const TARGET_LIMIT = 2000;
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
  /** Always asks, whatever the mode. */
  sensitive: boolean;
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
    sensitive: named.vault !== null && isSensitive(named.vault),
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
    sensitive: target.sensitive || (led.vault !== null && isSensitive(led.vault)),
  };
}

const REMOTE = /^[\s<>]*(?:https?:|[\\/]{2})/i;
/** Opens a reference definition, wherever it stands: the text can land inside a quote or a list. Footnotes are not definitions. */
const DEFINITION = /\[((?!\^[^\]\s]+\])(?:\\[\s\S]|[^[\]\\]){1,999})\]:/g;
const LOADING_TAG = /<(?:img|image|iframe|video|audio|source|link|script|object|embed|svg|style)\b[^>]*>?/gi;
const STYLE_ATTR = /\bstyle\s*=\s*(?:"[^"]*"?|'[^']*'?|[^\s>]+)/gi;
/** A CSS function that loads, or an escape that could spell one. */
const LOADING_STYLE = /(?:url|image|image-set)\s*\(|\\|&#|&[a-z]+;/i;
/** The page of a canvas link card and the image of a database formula. */
const LOADING_VALUE = /"url"\s*:\s*"\s*https?:[^"]*"?|\bimage\(\s*["'`]\s*(?:https?:|\/\/)[^"'`]*["'`]?/gi;

/**
 * Excerpts of what would be fetched from the web when `text` is shown in a note. Plain links do not count.
 * The text can be a fragment that lands in any context, so code and comments do not hide anything here.
 */
export function remoteLoads(text: string): string[] {
  const found = new Set<string>();
  const add = (excerpt: string) => found.add(excerpt.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT));
  // A canvas is JSON, where an escape can stand for any character.
  const decoded = text.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  for (const source of new Set([text, decoded])) {
    scanImages(source, add);
    for (const m of source.matchAll(DEFINITION)) {
      const target = targetAt(source, m.index + m[0].length);
      if (target !== null) add(`[${m[1].slice(0, 40)}]: ${target}`);
    }
    for (const m of source.matchAll(LOADING_TAG)) add(m[0]);
    for (const m of source.matchAll(STYLE_ATTR)) if (LOADING_STYLE.test(m[0])) add(m[0]);
    for (const m of source.matchAll(LOADING_VALUE)) add(m[0]);
  }
  return [...found].slice(0, MAX_EXCERPTS);
}

/** The link target starting at `at`, with escapes and entities resolved, or null when it is not on the web. */
function targetAt(source: string, at: number): string | null {
  const target = getMarkdownIt({ breaks: false }).utils.unescapeAll(source.slice(at, at + TARGET_LIMIT));
  return REMOTE.test(target) ? /^[\s<>]*([^\s<>)]*)/.exec(target)![1] : null;
}

function scanImages(source: string, add: (excerpt: string) => void): void {
  if (!source.includes('![')) return;
  const targets = new Set<string>();
  const image = (alt: string, target: string) => {
    if (targets.has(target)) return;
    targets.add(target);
    add(`![${alt.slice(0, 40)}](${target})`);
  };
  const open: { at: number; image: boolean }[] = [];
  let bangAt = -1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === '!') bangAt = i;
    else if (ch === '[') {
      const bang = i > 0 && bangAt === i - 1;
      open.push({ at: i, image: bang });
      if (!bang || source[i + 1] !== '[') continue;
      const target = targetAt(source, i + 2);
      if (target !== null) add(`![[${target}`);
    } else if (ch === ']') {
      const label = open.pop();
      if (!label?.image || source[i + 1] !== '(') continue;
      const target = targetAt(source, i + 2);
      if (target !== null) image(source.slice(label.at + 1, i), target);
    }
  }
  // The parser finds the images whose alt text holds an unpaired bracket in a code span or a tag.
  const bare = source.replace(/^[\s>]*(?:`{3,}|~{3,})?/gm, '');
  for (const body of new Set([source, bare])) {
    const visit = (tokens: Token[]) => {
      for (const t of tokens) {
        const src = t.type === 'video_embed' ? String((t.meta as { src?: unknown }).src) : t.type === 'image' ? (t.attrGet('src') ?? '') : '';
        if (REMOTE.test(src)) image(t.content, src);
        if (t.children) visit(t.children);
      }
    };
    visit(getMarkdownIt({ breaks: false }).parse(`x\n\n${body}`, {}));
  }
}

function* stringsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (typeof value === 'object' && value !== null) for (const v of Object.values(value)) yield* stringsIn(v);
}

/** The text a write would add. */
function writtenText(name: string, input: Record<string, unknown>): string {
  if (name === 'Edit') return text(input.new_string);
  if (name === 'NotebookEdit') return text(input.new_source);
  if (name === 'Write' || name === 'create_note') return text(input.content);
  return name === 'update_frontmatter' ? [...stringsIn(input.set)].join('\n\n') : '';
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
  const loads = remoteLoads(writtenText(name, input));
  const ask = (title: string, detail: string | undefined): PermissionDecision => ({
    kind: 'ask',
    title: loads.length ? `${title} (adds content that loads from the web)` : title,
    // First, because the cut content below may not reach that far.
    detail: loads.length ? `Loads from the web when the note is shown:\n${loads.join('\n')}\n\n${detail ?? ''}` : detail,
    paths: targets.map((t) => t.shown),
  });
  // A call that names no target cannot be judged, so the user sees it.
  if (!targets.length) return ask(`Use ${name}`, json(input));
  if (state.mode === 'accept-edits' && !loads.length && !targets.some((t) => t.outside || t.sensitive)) return ALLOW;
  return ask(editTitle(name, targets, exists), editDetail(name, input));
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
