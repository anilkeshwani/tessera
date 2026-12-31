import type { Token } from 'markdown-it';
import { normalizePath } from '@/core/path';
import { getMarkdownIt } from '@/editor/render/markdown';
import { editFiles, patchFile, patchTitle } from './approvalFiles';
import { PROVIDERS } from './providers';
import { INSTRUCTION_FILES } from './systemPrompt';
import { MCP_SERVER, type PermissionDecision, type PermissionRequest, type ApprovalFile, type PolicyState, type RealPaths } from './types';

const DETAIL_LIMIT = 2000;
const MCP_PREFIX = `mcp__${MCP_SERVER}__`;
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit', 'Delete']);
/** One call that changes several files, as `patchChanges` reads it. */
const PATCH = 'Patch';
/** Requests that a translator could not map to a tool. Two of them can have nothing in common, so none is remembered. */
const UNMAPPED = new Set(['Codex', 'Grok']);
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

/**
 * True when a file API that normalizes its paths reads this vault path as the same file. On Linux "a\b.md"
 * is one name, which such an API takes for "a/b.md".
 */
export const isPlainPath = (vaultPath: string) =>
  !/[\\\u0000-\u001f\u007f-\u009f]/.test(vaultPath) && (vaultPath === '' || !vaultPath.split('/').some((s) => s === '' || s === '.' || s === '..'));

type Places = Pick<PolicyState, 'vaultRoot' | 'isExcluded'>;

/** Where a command runs, or null for the vault folder. */
function commandFolder({ input, real }: PermissionRequest, state: Places): { label: string; outside: boolean; place: string } | null {
  if (!given(input.cwd)) return null;
  const cwd = text(input.cwd);
  if (!cwd) return { label: json(input.cwd), outside: true, place: '' };
  const { label, outside } = toTarget(cwd, state, real);
  return outside || label ? { label, outside, place: real?.paths.get(cwd) ?? absolutePath(cwd, state.vaultRoot) ?? cwd } : null;
}

/** Under which `PolicyState.sessionCommands` holds a command, or null for one that always asks. */
export function commandKey(req: PermissionRequest, state: Places): string | null {
  if (leavesSandbox(req.input) || given(req.input.extra)) return null;
  const folder = commandFolder(req, state);
  // No path holds a NUL, so the folder cannot be mistaken for a part of the command.
  return folder?.outside ? null : `${folder?.place ?? ''}\0${text(req.input.command)}`;
}

/** Whether allowing until the conversation ends has an effect: file edits always follow the mode instead. */
export function canRemember(req: PermissionRequest, state: Places): boolean {
  if (req.toolName === 'Bash') return commandKey(req, state) !== null;
  if (req.toolName === 'WebFetch') return fetchHost(req.input) !== null;
  return !FILE_TOOLS.has(req.toolName) && req.toolName !== PATCH && !UNMAPPED.has(req.toolName) && !req.toolName.startsWith(MCP_PREFIX);
}

/** Button text for "allow and remember" where that covers less than the tool as a whole. */
export function rememberLabel(req: PermissionRequest, state: Places): string | undefined {
  if (!canRemember(req, state)) return undefined;
  if (req.toolName === 'Bash') return 'Always allow this command';
  return req.toolName === 'WebFetch' ? `Always allow ${fetchHost(req.input)}` : undefined;
}

const PATCH_KINDS = ['add', 'update', 'delete', 'move'] as const;

/** One file of a `Patch` call, the form in which the translators pass on edits of several files. */
export interface PatchChange {
  path: string;
  kind: (typeof PATCH_KINDS)[number];
  moveTo?: string;
  /** Unified diff. */
  diff?: string;
  /** The complete new text. */
  content?: string;
}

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
 * vault paths for a vault write tool. For a command, the folder it names to run in. Empty for a tool the
 * policy does not judge by path.
 */
export function requestPaths({ toolName, input }: PermissionRequest, state: Pick<PolicyState, 'tool' | 'app'>): string[] {
  if (FILE_TOOLS.has(toolName)) return [fileArgument(input)].filter(Boolean);
  if (toolName === 'Bash') return [text(input.cwd)].filter(Boolean);
  if (toolName === PATCH) return [...new Set((patchChanges(input) ?? []).flatMap((c) => (c.moveTo ? [c.path, c.moveTo] : [c.path])))];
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
function toTarget(key: string, state: Places, real: RealPaths | undefined): Target {
  const named = locate(key, state.vaultRoot, state);
  const shown = named.vault ?? key;
  const target: Target = {
    vault: named.vault,
    shown,
    label: shown,
    outside: named.vault === null,
    excluded: named.excluded,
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
/** An autolink ("<https://...>") has another shape. */
const TAG_START = /<([a-z][a-z0-9-]{0,99})(?=[\t\n\f\r />])/gi;
/**
 * The end of a tag, or its next attribute: name, value in quotes, a quote that nothing closes, or an empty
 * group where a value without quotes starts.
 */
const TAG_PART = /[\t\n\f\r /]*(?:(>)|([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|(["'])|()))?)/y;
/** A value without quotes. */
const UNQUOTED = /[^\t\n\f\r >]*/y;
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
/** Longest text compared after a web address, counted from the start of the address. */
const PARAGRAPH_LIMIT = 2000;
const BLANK_LINE = /\n[ \t]*\n/g;
/** A line break with the quote marks and bullets that open the next line. */
const GAP = /\n[^\S\n]*(?:(?:>|[-*+](?=\s))[^\S\n]*)+/g;
/** One of them with the space that belongs to it. More space can be part of an address, so it stays. */
const MARKER = /(?:>|[-*+](?=\s|$))[^\S\n]?/g;

/**
 * Reads up to `length` characters from a position to the end of its paragraph, without the markers in each `GAP`.
 * Positions must ascend, so that the source is read once however many addresses it holds.
 */
function paragraphReader(source: string): (at: number, length: number) => string {
  let end = -1;
  let flat = '';
  /** Ends of the gaps in `source`, each with the difference between positions in `source` and `flat` after it. */
  let gaps: { end: number; shift: number }[] = [];
  let passed = 0;
  let shift = 0;
  return (at, length) => {
    if (at > end) {
      BLANK_LINE.lastIndex = Math.max(0, end);
      let blank = BLANK_LINE.exec(source);
      while (blank && blank.index < at) {
        // A line break can end one blank line and open the next.
        BLANK_LINE.lastIndex = blank.index + 1;
        blank = BLANK_LINE.exec(source);
      }
      end = blank?.index ?? source.length;
      gaps = [];
      passed = 0;
      shift = at;
      let removed = at;
      flat = source.slice(at, end).replace(GAP, (gap, index: number) => {
        const kept = gap.replace(MARKER, '');
        removed += gap.length - kept.length;
        gaps.push({ end: at + index + gap.length, shift: removed });
        return kept;
      });
    }
    while (passed < gaps.length && gaps[passed].end <= at) shift = gaps[passed++].shift;
    return flat.slice(at - shift, at - shift + length).trimEnd();
  };
}

/** A link target in angle brackets, which can hold spaces. The ">" is optional so that no part is read twice. */
const ANGLED = /<((?:\\.|[^<>\n\\])*)(>?)/g;

/**
 * Excerpts of the web addresses in `source`, by the complete run of characters up to the next space. The run
 * is kept whole because any part of an address can carry text out, also one after a bracket or a quote.
 * An address with spaces in angle brackets is listed whole as well.
 *
 * `paragraphs` gets each address with the rest of its paragraph, because Markdown and HTML have many ways to
 * make text after a space part of an address. The value is the address alone.
 */
export function webAddresses(source: string, paragraphs?: Map<string, string>): Map<string, string> {
  const found = new Map<string, string>();
  for (const s of readings(source)) {
    const rest = paragraphs && paragraphReader(s);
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
      if (rest) paragraphs.set(address + rest(ADDRESS.lastIndex, Math.max(0, PARAGRAPH_LIMIT - address.length)), address);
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

/** An attribute by the position of its value. `run` is the end of a value without quotes. */
interface FoundAttribute {
  tag: string;
  name: string;
  from: number;
  to: number;
  run?: number;
}

/**
 * The attributes with a value of every tag in `source`, read as a browser does. A tag without its ">" is text.
 * Each "<" can open a tag, also inside another one, because a fragment does not tell which of them is text.
 *
 * Values without quotes that end at the same place hold one another. Only the longest is listed, and the
 * longest that `LOADING_ATTR` names, because repeating the others would take quadratic time.
 */
function attributesIn(source: string): Attribute[] {
  const out: Attribute[] = [];
  /**
   * By where an attribute starts: whether the tag is closed after it. That depends on the position alone, so
   * the first tag to reach a position has listed all that follows it, and later ones stop there. This keeps
   * the scan linear when a tag opens inside another one.
   */
  const closedFrom = new Map<number, boolean>();
  let run = { from: 0, end: -1 };
  /** The last answer is kept, because every tag that opens inside the value asks for the same end. */
  const runEnd = (at: number): number => {
    if (at < run.from || at > run.end) {
      UNQUOTED.lastIndex = at;
      run = { from: at, end: at + UNQUOTED.exec(source)![0].length };
    }
    return run.end;
  };
  /** Start of the longest listed value by the end of its run, for all attributes and for loading ones. */
  const listed = [new Map<number, number>(), new Map<number, number>()];
  const isNew = ({ name, from, run: end }: FoundAttribute): boolean => {
    if (end === undefined) return true;
    const starts = listed[LOADING_ATTR.test(name) ? 1 : 0];
    if (from >= (starts.get(end) ?? Infinity)) return false;
    starts.set(end, from);
    return true;
  };
  for (const start of source.matchAll(TAG_START)) {
    const found: FoundAttribute[] = [];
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
        at = TAG_PART.lastIndex;
        const quoted = part[3] ?? part[4];
        if (quoted !== undefined) found.push({ tag: start[1], name: part[2], from: at - 1 - quoted.length, to: at - 1 });
        else if (part[6] !== undefined) {
          const from = at;
          at = runEnd(from);
          found.push({ tag: start[1], name: part[2], from, to: at, run: at });
        }
        closed = closedFrom.get(at);
      }
    }
    for (const p of passed) closedFrom.set(p, closed);
    if (closed) for (const a of found) if (isNew(a)) out.push({ tag: a.tag, name: a.name, value: source.slice(a.from, a.to) });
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
  /** Addresses that the file holds already, with the changed rest of their paragraph. */
  following: string[];
  /** The resulting file is unknown. */
  unknown: boolean;
}

/** What `texts`, each the new state of a file or a part of it, hold from the web that `current` does not. */
function newWebContent(texts: string[], current: string | undefined): Omit<WebContent, 'unknown'> {
  const before = unixLines(current ?? '');
  const paragraphs = new Map<string, string>();
  const present = webAddresses(before, paragraphs);
  const known = loadsIn(before);
  const out = { loads: [] as string[], addresses: [] as string[], following: [] as string[] };
  const added = (all: Map<string, string>, had: Map<string, string>) => [...all].filter(([key]) => !had.has(key)).map(([, excerpt]) => excerpt);
  for (const t of texts.map(unixLines)) {
    const rest = new Map<string, string>();
    out.loads.push(...added(loadsIn(t), known));
    out.addresses.push(...added(webAddresses(t, rest), present));
    // One with nothing after it equals its address, and a new address is listed above.
    for (const [key, address] of rest) if (!paragraphs.has(key) && !present.has(key) && present.has(address)) out.following.push(key.slice(0, EXCERPT_LIMIT).replace(/\n/g, ' '));
  }
  return { loads: shorten(out.loads), addresses: shorten(out.addresses), following: shorten(out.following) };
}

/** Judges the resulting file where it is known, because an edit can complete an image out of harmless pieces. */
function addedWebContent(name: string, input: Record<string, unknown>, current: string | undefined): WebContent {
  const written = writtenText(name, input);
  const results = name === 'Edit' ? editResults(input, current) : [written];
  const added = newWebContent(results ?? [written], current);
  return {
    ...added,
    addresses: shorten([...spacedAddresses(name, input, unixLines(current ?? '')), ...added.addresses]),
    // The CLI matches text more loosely than this does, so an edit that cannot be replayed here always asks.
    unknown: results === null,
  };
}

/** The lines a unified diff adds. Its "+++" header stays in as harmless text, because an added line can look like one. */
const addedLines = (diff: string) =>
  unixLines(diff)
    .split('\n')
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1))
    .join('\n');

/** Line comparisons `applyDiff` makes before it gives up, because repeated lines can take quadratic time. */
const MAX_COMPARISONS = 5_000_000;

/**
 * The text after a unified diff, or null when its hunks do not fit `current` in exactly one way. A hunk
 * whose old lines stand in several places counts as such, whatever line it names.
 */
export function applyDiff(diff: string, current: string): string | null {
  const before = unixLines(current).split('\n');
  const lines = unixLines(diff).replace(/\n$/, '').split('\n');
  const out: string[] = [];
  let done = 0;
  let hunks = 0;
  /** End of the last range of old lines that a hunk names. */
  let named = 0;
  /** A hunk fits only on other lines than it names. */
  let shifted = false;
  /** A hunk has nothing but its line number to place it. */
  let blind = false;
  let comparisons = 0;
  for (let i = 0; i < lines.length; ) {
    const head = /^@@(?: -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@)?/.exec(lines[i++]);
    // The file names before the first hunk. After it, the counts of the hunk were wrong.
    if (!head) {
      if (hunks) return null;
      continue;
    }
    hunks++;
    const numbered = head[1] !== undefined;
    let [olds, news] = numbered ? [Number(head[2] ?? 1), Number(head[3] ?? 1)] : [Infinity, Infinity];
    const old: string[] = [];
    const fresh: string[] = [];
    while (i < lines.length && (olds > 0 || news > 0 || lines[i].startsWith('\\')) && (numbered || !lines[i].startsWith('@@'))) {
      const line = lines[i++];
      const sign = line[0] ?? ' ';
      if (sign === '\\') continue;
      if (!' +-'.includes(sign)) return null;
      if (sign !== '+') {
        old.push(line.slice(1));
        olds--;
      }
      if (sign !== '-') {
        fresh.push(line.slice(1));
        news--;
      }
    }
    if (numbered && (olds || news)) return null;
    // A hunk without old lines names the line it goes after.
    let at = numbered ? Number(head[1]) - (old.length ? 1 : 0) : -1;
    if (numbered) {
      if (at < named) return null;
      named = at + old.length;
    }
    if (old.length) {
      const found: number[] = [];
      for (let n = 0; n + old.length <= before.length && found.length < 2; n++) {
        let same = 0;
        while (same < old.length && before[n + same] === old[same]) same++;
        if ((comparisons += same + 1) > MAX_COMPARISONS) return null;
        if (same === old.length) found.push(n);
      }
      if (found.length !== 1) return null;
      shifted ||= numbered && found[0] !== at;
      [at] = found;
    } else blind = true;
    if (at < done || at > before.length || (shifted && blind)) return null;
    // One by one, because a long list of arguments overflows the stack.
    for (; done < at; done++) out.push(before[done]);
    for (const l of fresh) out.push(l);
    done += old.length;
  }
  if (!hunks) return null;
  for (; done < before.length; done++) out.push(before[done]);
  return out.join('\n');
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
    return { ...newWebContent(texts, currents?.get(change.moveTo ?? change.path)), unknown: !known };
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
    const key = commandKey(req, state);
    if (key !== null && state.sessionCommands.has(key)) return ALLOW;
    const free = leavesSandbox(input) || PROVIDERS[state.provider ?? 'claude'].shell === 'unsandboxed';
    const folder = commandFolder(req, state);
    const extra = given(input.extra) ? `Also asks for:\n${text(input.extra) || json(input.extra)}\n\n` : '';
    return { kind: 'ask', title: `Run a command${free ? ' outside the sandbox' : ''}${folder ? ` in ${folder.label}` : ''}`, detail: extra + command, paths: [] };
  }

  if (toolName === 'WebSearch') return ALLOW;
  if (toolName === 'WebFetch') {
    const host = fetchHost(input);
    if (host !== null && state.sessionHosts.has(host)) return ALLOW;
    return { kind: 'ask', title: host === null ? 'Fetch a web page' : `Fetch a page from ${host}`, detail: text(input.url), paths: [] };
  }
  if (state.mode === 'read-only') return READ_ONLY;
  return state.sessionAllowed.has(toolName) && !UNMAPPED.has(toolName) ? ALLOW : { kind: 'ask', title: `Use ${toolName}`, detail: json(input), paths: [] };
}
