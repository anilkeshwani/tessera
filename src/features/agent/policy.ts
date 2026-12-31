import type { Token } from 'markdown-it';
import { normalizePath } from '@/core/path';
import { getMarkdownIt } from '@/editor/render/markdown';
import { INSTRUCTION_FILES } from './systemPrompt';
import { MCP_SERVER, type PermissionDecision, type PermissionRequest, type PolicyState, type RealPaths } from './types';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
/** Bash and the tools around its background commands. */
export const SHELL_TOOLS: readonly string[] = ['Bash', 'BashOutput', 'KillBash', 'KillShell', 'Monitor', 'PowerShell'];
const WEB_TOOLS: readonly string[] = ['WebSearch', 'WebFetch'];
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
const DEFINITION = /\[((?!\^[^[\]\s]+\])(?:\\[\s\S]|[^[\]\\]){1,999})\]:/g;
/** The rest of a tag. A ">" inside a quoted value does not end it. */
const TAG_REST = `(?:[^>"']+|"[^"]*"|'[^']*'|["'])*>?`;
const LOADING_NAMES = 'img|image|iframe|video|audio|source|link|script|object|embed|svg|style';
const LOADING_TAG = new RegExp(`<(?:${LOADING_NAMES})\\b${TAG_REST}`, 'gi');
const LOADING_NAME = new RegExp(`^(?:${LOADING_NAMES})$`, 'i');
/** An autolink ("<https://...>") has another shape. */
const TAG_START = /<([a-z][a-z0-9-]{0,99})(?=[\t\n\f\r />])/gi;
/** The end of a tag, or its next attribute: name, value in one of three forms, or a quote that nothing closes. */
const TAG_PART = /[\t\n\f\r /]*(?:(>)|([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|(["'])|([^\t\n\f\r >]*)))?)/y;
/** Attributes that load on one element or another. */
const LOADING_ATTR = /^(?:background|src|srcset|poster)$/i;
const STYLE_ATTR = /\bstyle\s*=\s*(?:"[^"]*"?|'[^']*'?|[^\s>]+)/gi;
/** A CSS function that loads, or an escape that could spell one. */
const LOADING_STYLE = /(?:url|image|image-set)\s*\(|\\|&#|&[a-z]+;/i;
/** The page of a canvas link card and the image of a database formula. */
const LOADING_VALUE = /"url"\s*:\s*"\s*https?:[^"]*"?|\bimage\(\s*["'`]\s*(?:https?:|\/\/)[^"'`]*["'`]?/gi;

const LETTERS: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
const ENTITIES: Record<string, string> = { colon: ':', sol: '/', bsol: '\\', NewLine: '\n', Tab: '\t', period: '.', commat: '@', amp: '&' };
const character = (code: number) => (code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd');

/** Resolves the string escapes of JSON and double-quoted YAML, the formats of canvases, databases and frontmatter. */
const unescapeStrings = (s: string) =>
  s.replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|U([0-9a-fA-F]{8})|([ntrbf/"\\])|\r?\n[ \t]*)/g, (_, u?: string, x?: string, long?: string, one?: string) => {
    const hex = u ?? x ?? long;
    if (hex) return character(parseInt(hex, 16));
    return one ? (LETTERS[one] ?? one) : '\n';
  });
const unescapeMarkdown = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
const unescapeHtml = (s: string) =>
  s.replace(/&(?:#x0*([0-9a-f]{1,6});?|#0*(\d{1,7});?|([a-z]+);)/gi, (all, hex?: string, dec?: string, name?: string) =>
    name ? (ENTITIES[name] ?? all) : character(hex ? parseInt(hex, 16) : Number(dec)),
  );
const unescapePercent = (s: string) => s.replace(/%3a/gi, ':').replace(/%2f/gi, '/');

/** The text under each layer of escapes, because the place it is shown in decides which of them apply. */
function readings(source: string): Set<string> {
  const strings = unescapeStrings(source);
  const markdown = unescapeMarkdown(strings);
  const html = unescapeHtml(markdown);
  const direct = unescapeHtml(source);
  return new Set([source, strings, markdown, html, unescapePercent(html), direct, unescapePercent(direct)]);
}

/** The start of a web address as a browser reads it: "\" counts as "/", their number is free and line breaks and tabs are dropped. */
const ADDRESS = /h[\t\n\r]*t[\t\n\r]*t[\t\n\r]*p[\t\n\r]*(?:s[\t\n\r]*)?:(?:[\t\n\r]*[\\/])*[\t\n\r]*|[\\/](?:[\t\n\r]*[\\/])+[\t\n\r]*/gi;
/** Links that open an app or a local file. */
const LOCAL_SCHEME = /\b(?:file:\/\/\/|(?:obsidian|tessera):\/\/)$/i;
const RUN = /(?:\S|\ufeff)*/y;
/** A link target in angle brackets, which can hold spaces. The ">" is optional so that no part is read twice. */
const ANGLED = /<((?:\\.|[^<>\n\\])*)(>?)/g;

/**
 * Excerpts of the web addresses in `source`, by the complete run of characters up to the next space. The run
 * is kept whole because any part of an address can carry text out, also one after a bracket or a quote.
 * An address with spaces in angle brackets is listed whole as well.
 */
export function webAddresses(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const s of readings(source)) {
    ADDRESS.lastIndex = 0;
    for (let m = ADDRESS.exec(s); m; m = ADDRESS.exec(s)) {
      const at = ADDRESS.lastIndex;
      if (LOCAL_SCHEME.test(s.slice(Math.max(0, m.index - 10), at))) continue;
      // Elsewhere slashes with a backslash or a line break between them are mostly LaTeX, paths and code.
      const plain = /^h/i.test(m[0]) || /^\/+$/.test(m[0]);
      if (!plain && !/^[^\s/\\]*[.\u3002\uff0e\uff61]/.test(s.slice(at, at + TARGET_LIMIT))) continue;
      RUN.lastIndex = at;
      const run = RUN.exec(s)![0];
      // The run counts as one address, which also keeps this linear for a long one.
      ADDRESS.lastIndex = at + run.length;
      if (!/[\p{L}\p{N}]/u.test(run)) continue;
      const address = m[0].replace(/[\t\n\r]/g, '').replace(/[\\/]+$/, '//') + run;
      if (!found.has(address)) found.set(address, address.slice(0, EXCERPT_LIMIT).replace(/["'`)\]}>]+$/, ''));
    }
  }
  for (const s of new Set([source, unescapeStrings(source)])) {
    for (const [, target, end] of s.matchAll(ANGLED)) {
      if (!end || !/\S\s+\S/.test(target)) continue;
      // Read after the brackets are found, because an escaped ">" does not close them.
      for (const address of readings(target)) if (REMOTE.test(address)) found.set(address, address.trim().slice(0, EXCERPT_LIMIT));
    }
  }
  return found;
}

/** Excerpts of what `loadsIn` finds, for the approval prompt. */
export const remoteLoads = (text: string): string[] => shorten(loadsIn(text).values());
const shorten = (excerpts: Iterable<string>) => [...new Set(excerpts)].slice(0, MAX_EXCERPTS);

interface Attribute {
  tag: string;
  name: string;
  value: string;
}

/**
 * The attributes with a value of every tag in `source`, read as a browser does. A tag without its ">" is text.
 * Each "<" can open a tag, also inside another one, because a fragment does not tell which of them is text.
 */
function attributesIn(source: string): Attribute[] {
  const out: Attribute[] = [];
  /** By where an attribute starts: whether the tag is closed after it. Reading on from there once keeps this linear. */
  const closedFrom = new Map<number, boolean>();
  for (const start of source.matchAll(TAG_START)) {
    const found: Attribute[] = [];
    const passed: number[] = [];
    let at = start.index + start[0].length;
    let closed = closedFrom.get(at);
    while (closed === undefined) {
      passed.push(at);
      TAG_PART.lastIndex = at;
      const part = TAG_PART.exec(source);
      if (!part || part[5]) closed = false;
      else if (part[1]) closed = true;
      else {
        const value = part[3] ?? part[4] ?? part[6];
        if (value !== undefined) found.push({ tag: start[1], name: part[2], value });
        at = TAG_PART.lastIndex;
        closed = closedFrom.get(at);
      }
    }
    for (const p of passed) closedFrom.set(p, closed);
    if (closed) for (const a of found) out.push(a);
  }
  return out;
}

type AddLoad = (excerpt: string, key?: string) => void;

/**
 * What would be fetched from the web when `text` is shown in a note: excerpts by a key that also tells
 * apart what an excerpt cuts off. Plain Markdown links do not count.
 * The text can be a fragment that lands in any context, so code and comments do not hide anything here.
 */
function loadsIn(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const add: AddLoad = (excerpt, key = excerpt) => {
    if (!found.has(key)) found.set(key, excerpt.slice(0, 2 * EXCERPT_LIMIT).replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT));
  };
  for (const source of new Set([text, unescapeStrings(text)])) {
    scanImages(source, add);
    for (const m of source.matchAll(DEFINITION)) {
      const at = m.index + m[0].length;
      const target = targetAt(source, at);
      if (target !== null) add(`[${m[1].slice(0, 40)}]: ${target}`, `[]:${rawTarget(source, at)}`);
    }
    for (const m of source.matchAll(LOADING_TAG)) add(m[0]);
    for (const { tag, name, value } of attributesIn(source)) {
      if (LOADING_NAME.test(tag)) continue;
      // Other attributes count only with an address. No address does without one of these characters.
      if (LOADING_ATTR.test(name) || (/[:/\\&%]/.test(value) && webAddresses(value).size)) add(`<${tag} ${name}="${value}"`, `<${name.toLowerCase()}=${value}`);
    }
    for (const m of source.matchAll(STYLE_ATTR)) if (LOADING_STYLE.test(m[0])) add(m[0]);
    for (const m of source.matchAll(LOADING_VALUE)) add(m[0]);
  }
  return found;
}

/** The link target starting at `at`, with escapes and entities resolved, or null when it is not on the web. */
function targetAt(source: string, at: number): string | null {
  const target = getMarkdownIt({ breaks: false }).utils.unescapeAll(source.slice(at, at + TARGET_LIMIT));
  return REMOTE.test(target) ? /^[\s<>]*([^\s<>)]*)/.exec(target)![1] : null;
}

/** The target as written, with whatever follows it directly: a bracket in an address does not have to end it. */
const rawTarget = (source: string, at: number) => /^\s*(?:<[^\n]*|\S*)/.exec(source.slice(at, at + TARGET_LIMIT))![0].trim();

function scanImages(source: string, add: AddLoad): void {
  if (!source.includes('![')) return;
  const excerpts = new Map<string, string>();
  const image = (alt: string, target: string, key: string) => {
    const excerpt = excerpts.get(target) ?? `![${alt.slice(0, 40)}](${target})`;
    excerpts.set(target, excerpt);
    add(excerpt, `![](${key}`);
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
      if (target !== null) add(`![[${target}`, `![[${rawTarget(source, i + 2)}`);
    } else if (ch === ']') {
      const label = open.pop();
      if (!label?.image || source[i + 1] !== '(') continue;
      const target = targetAt(source, i + 2);
      if (target !== null) image(source.slice(label.at + 1, i), target, rawTarget(source, i + 2));
    }
  }
  // The parser finds the images whose alt text holds an unpaired bracket in a code span or a tag.
  const bare = source.replace(/^[\s>]*(?:`{3,}|~{3,})?/gm, '');
  for (const body of new Set([source, bare])) {
    const visit = (tokens: Token[]) => {
      for (const t of tokens) {
        const src = t.type === 'video_embed' ? String((t.meta as { src?: unknown }).src) : t.type === 'image' ? (t.attrGet('src') ?? '') : '';
        if (REMOTE.test(src)) image(t.content, src, src);
        if (t.children) visit(t.children);
      }
    };
    visit(getMarkdownIt({ breaks: false }).parse(`x\n\n${body}`, {}));
  }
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

const unixLines = (s: string) => s.replace(/\r\n/g, '\n');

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

/** Properties that are an address with spaces inside. A browser loads such a value whole, as the address of a cover for example. */
const spacedAddresses = (name: string, input: Record<string, unknown>, current: string) =>
  name === 'update_frontmatter'
    ? [...stringsIn(input.set)]
        .filter((v) => /\S\s+\S/.test(v) && REMOTE.test(v) && !current.includes(v))
        .map((v) => v.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT))
    : [];

interface WebContent {
  /** Excerpts of what the write makes the file load. */
  loads: string[];
  /** Addresses that the file does not hold in exactly this form yet. */
  addresses: string[];
  /** The resulting file is unknown. */
  unknown: boolean;
}

/** Judges the resulting file where it is known, because an edit can complete an image out of harmless pieces. */
function addedWebContent(name: string, input: Record<string, unknown>, current: string | undefined): WebContent {
  const written = writtenText(name, input);
  const results = name === 'Edit' ? editResults(input, current) : [written];
  const before = unixLines(current ?? '');
  const present = webAddresses(before);
  const known = loadsIn(before);
  const texts = (results ?? [written]).map(unixLines);
  const added = (all: Map<string, string>, had: Map<string, string>) => [...all].filter(([key]) => !had.has(key)).map(([, excerpt]) => excerpt);
  return {
    loads: shorten(texts.flatMap((t) => added(loadsIn(t), known))),
    addresses: shorten([...spacedAddresses(name, input, before), ...texts.flatMap((t) => added(webAddresses(t), present))]),
    // The CLI matches text more loosely than this does, so an edit that cannot be replayed here always asks.
    unknown: results === null,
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

function decideEdit(name: string, input: Record<string, unknown>, targets: Target[], state: PolicyState, exists: (path: string) => boolean, current: string | undefined): PermissionDecision {
  const blocked = targets.find((t) => t.excluded);
  if (blocked) return excluded(blocked.shown);
  if (state.mode === 'read-only') return READ_ONLY;
  const { loads, addresses, unknown } = addedWebContent(name, input, current);
  const suffix = loads.length ? ' (adds content that loads from the web)' : addresses.length ? ' (adds a web address)' : unknown ? ' (result unknown)' : '';
  const warnings = [
    loads.length ? `Loads from the web when the note is shown:\n${loads.join('\n')}\n\n` : '',
    addresses.length ? `Adds web addresses:\n${addresses.join('\n')}\n\n` : '',
    unknown && !loads.length ? 'The resulting file could not be worked out, so what it will load from the web is unknown.\n\n' : '',
  ].join('');
  const ask = (title: string, detail: string | undefined): PermissionDecision => ({
    kind: 'ask',
    title: title + suffix,
    // First, because the cut content below may not reach that far.
    detail: warnings ? warnings + (detail ?? '') : detail,
    paths: targets.map((t) => t.shown),
  });
  // A call that names no target cannot be judged, so the user sees it.
  if (!targets.length) return ask(`Use ${name}`, json(input));
  if (state.mode === 'accept-edits' && !suffix && !targets.some((t) => t.outside || t.sensitive)) return ALLOW;
  return ask(editTitle(name, targets, exists), editDetail(name, input));
}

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
    return target.outside ? { kind: 'ask', title: `Read ${target.label} outside the vault`, paths: [target.shown] } : ALLOW;
  }

  if (!state.allowShell && SHELL_TOOLS.includes(toolName)) return deny('The user turned off shell commands for the agent.');
  if (!state.allowWeb && WEB_TOOLS.includes(toolName)) return deny('The user turned off web search and fetch for the agent.');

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
