import type { Token } from 'markdown-it';
import { getMarkdownIt } from '@/editor/render/markdown';
import { liveParts } from './liveMarkdown';
import { unixLines } from './patchApply';

const MAX_EXCERPTS = 5;
const EXCERPT_LIMIT = 200;
/** Longest link target looked at. */
const TARGET_LIMIT = 2000;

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
/** A line that only opens or closes a code block. Its characters never belong to an address. */
const FENCE_LINE = '\\n[^\\S\\n]*(?:>[^\\S\\n]*)*(?:`{3,}|~{3,})[^\\S\\n]*(?=\\n|$)';
/** A fence line, or a line break with the quote marks and bullets that open the next line. */
const GAP = new RegExp(`(${FENCE_LINE})|\\n[^\\S\\n]*(?:(?:>|[-*+](?=\\s))[^\\S\\n]*)+`, 'g');
/** One of them with the space that belongs to it. More space can be part of an address, so it stays. */
const MARKER = /(?:>|[-*+](?=\s|$))[^\S\n]?/g;

/**
 * Reads up to `length` characters from a position to the end of its paragraph, without the fence lines and the markers in each `GAP`.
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
      flat = source.slice(at, end).replace(GAP, (gap, fence: string | undefined, index: number) => {
        const kept = fence ? '' : gap.replace(MARKER, '');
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
export const remoteLoads = (text: string, markdown = false): string[] => shorten(loadsIn(text, markdown).values());
export const shorten = (excerpts: Iterable<string>) => [...new Set(excerpts)].slice(0, MAX_EXCERPTS);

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
 * apart what an excerpt cuts off and in which context it loads. Plain Markdown links do not count.
 * With `markdown`, `text` is a complete note, so what it shows as code or hides does not count either.
 * Otherwise it can be a fragment that lands in any context, so nothing in it hides a load.
 */
function loadsIn(text: string, markdown: boolean): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of liveParts(text, markdown)) {
    const loads = scanLoads(part.text);
    for (const context of part.contexts) for (const [key, excerpt] of loads) found.set(`${context}\0${key}`, excerpt);
  }
  return found;
}

function scanLoads(text: string): Map<string, string> {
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

/** Addresses with spaces inside among the values of properties. A browser loads such a value whole, as the address of a cover for example. */
export function spacedAddresses(values: Iterable<string>, current: string | undefined): string[] {
  const before = unixLines(current ?? '');
  return [...values].filter((v) => /\S\s+\S/.test(v) && REMOTE.test(v) && !before.includes(v)).map((v) => v.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT));
}

export interface NewWebContent {
  /** Excerpts of what the write makes the file load. */
  loads: string[];
  /** Addresses that the file does not hold in exactly this form yet. */
  addresses: string[];
  /** Addresses that the file holds already, with the changed rest of their paragraph. */
  following: string[];
}

/**
 * What `texts` hold from the web that `current` does not. `whole` says that each text is the complete new
 * state of the file and not a part of it, `markdown` that the file is a note.
 */
export function newWebContent(texts: string[], current: string | undefined, { markdown, whole }: { markdown: boolean; whole: boolean }): NewWebContent {
  const before = unixLines(current ?? '');
  const paragraphs = new Map<string, string>();
  const present = webAddresses(before, paragraphs);
  const known = loadsIn(before, markdown);
  const out = { loads: [] as string[], addresses: [] as string[], following: [] as string[] };
  const added = (all: Map<string, string>, had: Map<string, string>) => [...all].filter(([key]) => !had.has(key)).map(([, excerpt]) => excerpt);
  for (const t of texts.map(unixLines)) {
    const rest = new Map<string, string>();
    out.loads.push(...added(loadsIn(t, markdown && whole), known));
    out.addresses.push(...added(webAddresses(t, rest), present));
    // One with nothing after it equals its address, and a new address is listed above.
    for (const [key, address] of rest) if (!paragraphs.has(key) && !present.has(key) && present.has(address)) out.following.push(key.slice(0, EXCERPT_LIMIT).replace(/\n/g, ' '));
  }
  return { loads: shorten(out.loads), addresses: shorten(out.addresses), following: shorten(out.following) };
}
