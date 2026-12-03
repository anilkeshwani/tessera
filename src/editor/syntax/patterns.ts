/** Syntax helpers shared by live preview, reading view and autocomplete. Pure, no DOM. */

/** Characters allowed in a tag after the "#": letters, digits, "_", "-", "/" and non-ASCII symbols (emoji). */
export const TAG_CHAR = /[\p{L}\p{N}_\-/\p{Extended_Pictographic}‍️]/u;
/** A whole tag including "#", anchored at the start of the input. */
export const TAG_RE = /^#[\p{L}\p{N}_\-/\p{Extended_Pictographic}‍️]+/u;

/** True when the tag body (without "#") has at least one non-digit character. */
export function isValidTagBody(body: string): boolean {
  return body.length > 0 && !/^[\d/]+$/.test(body) && !body.startsWith('/');
}

/** Block id at the end of a line: " ^abc-1". */
export const BLOCK_ID_RE = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;

export interface ParsedWikilink {
  /** Target path as written, without subpath: "Folder/Note". Empty for "[[#Heading]]". */
  path: string;
  /** "" or "#Heading", "#^block". */
  subpath: string;
  /** Text after the first unescaped "|", or undefined. */
  alias?: string;
  /** "Note#Heading" as passed to openLink. */
  linktext: string;
}

/** Parses the inside of "[[...]]" (without brackets). Handles "\|" used inside tables. */
export function parseWikilinkInner(inner: string): ParsedWikilink {
  let target = inner;
  let alias: string | undefined;
  const m = /(?<!\\)\|/.exec(inner) ?? /\\\|/.exec(inner);
  if (m) {
    target = inner.slice(0, m.index);
    alias = inner.slice(m.index + m[0].length);
  }
  // A backslash before "#" is an escape, as before "|" in table cells.
  target = target.trim().replace(/\\#/g, '#');
  const hash = target.indexOf('#');
  const path = hash < 0 ? target : target.slice(0, hash);
  const subpath = hash < 0 ? '' : target.slice(hash);
  return { path: path.trim(), subpath, alias, linktext: target };
}

/** Text shown for a wikilink: alias, or target with "#" rendered as " > ". */
export function wikilinkDisplay(link: ParsedWikilink): string {
  if (link.alias !== undefined && link.alias !== '') return link.alias;
  const sub = link.subpath.replace(/^#\^?/, '').split('#').filter(Boolean).join(' > ');
  if (!link.path) return sub;
  return sub ? `${link.path} > ${sub}` : link.path;
}

export interface EmbedSize {
  width?: number;
  height?: number;
}

/** Parses an embed alias "100" or "640x480" into a size. Null when the alias is not a size. */
export function parseEmbedSize(alias: string | undefined): EmbedSize | null {
  if (!alias) return null;
  const m = /^\s*(\d+)(?:\s*x\s*(\d+))?\s*$/.exec(alias);
  if (!m) return null;
  return { width: Number(m[1]), height: m[2] ? Number(m[2]) : undefined };
}

/** Splits a Markdown image alt "alt|100x200" into alt text and size. */
export function splitImageAlt(alt: string): { alt: string; size: EmbedSize | null } {
  const bar = alt.lastIndexOf('|');
  if (bar >= 0) {
    const size = parseEmbedSize(alt.slice(bar + 1));
    if (size) return { alt: alt.slice(0, bar), size };
  }
  const only = parseEmbedSize(alt);
  if (only) return { alt: '', size: only };
  return { alt, size: null };
}

export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif']);
export const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'ogg', '3gp', 'flac']);
export const VIDEO_EXT = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv']);

export type EmbedKind = 'image' | 'audio' | 'video' | 'pdf' | 'note' | 'other';

export function embedKind(path: string): EmbedKind {
  const clean = path.split('#')[0];
  const dot = clean.lastIndexOf('.');
  const ext = dot < 0 ? '' : clean.slice(dot + 1).toLowerCase();
  if (!ext || ext === 'md' || ext === 'markdown') return 'note';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (ext === 'pdf') return 'pdf';
  return 'other';
}

/** Whether a link target looks like an external URL. */
export function isExternalUrl(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
}

export interface CalloutInfo {
  /** Canonical type after alias resolution, lowercase. */
  type: string;
  /** Type exactly as written, lowercase. Used for data-callout so custom CSS can target it. */
  rawType: string;
  title: string;
  /** "" not foldable, "+" expanded, "-" collapsed. */
  fold: '' | '+' | '-';
}

const CALLOUT_ALIASES: Record<string, string> = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning',
  fail: 'failure', missing: 'failure', error: 'danger', cite: 'quote',
};

const CALLOUT_TYPES = new Set(['note', 'abstract', 'info', 'todo', 'tip', 'important', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote']);

/** Lucide icon per canonical callout type. */
export const CALLOUT_ICONS: Record<string, string> = {
  note: 'pencil', abstract: 'clipboard-list', info: 'info', todo: 'circle-check', tip: 'flame', important: 'flame',
  success: 'check', question: 'circle-help', warning: 'triangle-alert', failure: 'x', danger: 'zap', bug: 'bug',
  example: 'list', quote: 'quote',
};

export const CALLOUT_HEADER_RE = /^\[!([^\]\s]+)\]([+-]?)(?:\s+(.*))?$/;

/** Parses the first line of a blockquote's content (after "> "), or null when it is not a callout. */
export function parseCalloutHeader(firstLine: string): CalloutInfo | null {
  const m = CALLOUT_HEADER_RE.exec(firstLine.trim());
  if (!m) return null;
  const rawType = m[1].toLowerCase();
  const aliased = CALLOUT_ALIASES[rawType] ?? rawType;
  const type = CALLOUT_TYPES.has(aliased) ? aliased : 'note';
  const title = (m[3] ?? '').trim() || rawType.charAt(0).toUpperCase() + rawType.slice(1);
  return { type, rawType, title, fold: (m[2] as '' | '+' | '-') ?? '' };
}

/** Callout type names for autocomplete and the insert-callout menu. */
export const CALLOUT_TYPE_NAMES = [...CALLOUT_TYPES, ...Object.keys(CALLOUT_ALIASES)];

/** Highlight color emoji after "==" mapped to a color name. */
export const HIGHLIGHT_COLORS: Record<string, string> = {
  '\u{1F534}': 'red', '\u{1F7E0}': 'orange', '\u{1F7E1}': 'yellow', '\u{1F7E2}': 'green', '\u{1F535}': 'blue', '\u{1F7E3}': 'purple',
};

/** Strips a leading highlight color emoji, returning the color name if present. */
export function splitHighlightColor(text: string): { color: string | null; text: string } {
  for (const [emoji, color] of Object.entries(HIGHLIGHT_COLORS)) {
    if (text.startsWith(emoji)) return { color, text: text.slice(emoji.length) };
  }
  return { color: null, text };
}

/** GitHub-style heading slug used for anchors. */
export function slugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
}
