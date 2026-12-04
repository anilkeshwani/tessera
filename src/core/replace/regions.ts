import { CST, Parser } from 'yaml';

/**
 * Parts of a note that vault-wide replace treats with care, found without a full Markdown parse so
 * it stays fast on 10,000 notes. Every finder errs toward protecting too much: a missed replacement
 * is visible in the preview, a corrupted note is not.
 *
 * - `key`: frontmatter delimiters and property names, including keys inside flow mappings
 *   (`obj: {otter: river}`) and explicit keys (`? otter`). Never replaced.
 * - `code`: fenced code blocks (any indent, inside quotes and lists too) and inline code spans.
 * - `link`: wikilink and embed targets (the part before "|"), Markdown link destinations (nested
 *   parentheses included), reference definitions and the references that use them, autolinks and
 *   bare URLs. Aliases and link text are ordinary text.
 */

export type GuardKind = 'key' | 'code' | 'link';

/** Sorted, non-overlapping [start, end) ranges of one kind. */
export type Ranges = number[];

export interface Regions {
  key: Ranges;
  code: Ranges;
  link: Ranges;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const FM_EMPTY_RE = /^---\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const FENCE_RE = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/;
const WIKI_RE = /!?\[\[([^[\]\n]*)\]\]/g;
const MD_LINK_OPEN_RE = /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\(/g;
// "[label]: destination", indented at most three spaces.
// Footnote definitions ("[^1]: text") start with a caret and are ordinary text.
const REF_DEF_RE = /^ {0,3}\[(?!\^)((?:[^[\]\n\\]|\\.)+)\]:[ \t]*(?:\r?\n[ \t]*)?(<[^<>\n]*>|\S+)/gm;
const BRACKETS_RE = /\[((?:[^[\]\n\\]|\\.)+)\]/g;
const AUTOLINK_RE = /<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^<>\s]*)>/g;
const BARE_URL_RE = /\b(?:https?|obsidian|file|mailto):(?:\/\/)?[^\s<>()[\]"'`]+/g;

/** End of the frontmatter block (0 when the note has none). */
export function frontmatterEnd(text: string): number {
  const m = FM_RE.exec(text) ?? FM_EMPTY_RE.exec(text);
  return m ? m[0].length : 0;
}

function lineEndAt(text: string, from: number): number {
  const nl = text.indexOf('\n', from);
  return nl < 0 ? text.length : nl;
}

/** Delimiter lines and property names of the frontmatter. */
function keyRanges(text: string, fmEnd: number): Ranges {
  if (!fmEnd) return [];
  const first = lineEndAt(text, 0);
  const closing = text.lastIndexOf('\n', text[fmEnd - 1] === '\n' ? fmEnd - 2 : fmEnd - 1) + 1;
  const out: Ranges = [0, first, closing, fmEnd];
  const offset = first + 1;
  for (const token of new Parser().parse(text.slice(offset, closing))) {
    if (token.type !== 'document') continue;
    CST.visit(token, (item) => {
      if (!item.key) return;
      const start = offset + item.key.offset;
      const colon = item.sep?.find((t) => t.type === 'map-value-ind');
      out.push(start, colon ? offset + colon.offset + 1 : start + CST.stringify(item.key).length);
    });
  }
  return out;
}

/** Fenced code blocks, then inline code spans outside them. */
function codeRanges(text: string, from: number): Ranges {
  const fences: Ranges = [];
  let pos = from;
  let open: { marker: string; len: number; start: number } | null = null;
  while (pos <= text.length) {
    const end = lineEndAt(text, pos);
    const line = text.slice(pos, end).replace(/\r$/, '');
    const m = FENCE_RE.exec(line);
    if (open) {
      if (m && m[1][0] === open.marker && m[1].length >= open.len && !m[2].trim()) {
        fences.push(open.start, end);
        open = null;
      }
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      open = { marker: m[1][0], len: m[1].length, start: pos };
    }
    if (end >= text.length) break;
    pos = end + 1;
  }
  // An unclosed fence runs to the end of the note.
  if (open) fences.push(open.start, text.length);

  const out: Ranges = [];
  let seg = from;
  for (let i = 0; i <= fences.length; i += 2) {
    const segEnd = i < fences.length ? fences[i] : text.length;
    inlineCode(text, seg, segEnd, out);
    if (i < fences.length) {
      out.push(fences[i], fences[i + 1]);
      seg = fences[i + 1];
    }
  }
  return out;
}

/** Backtick spans in text[from, to): a run of n backticks up to the next run of exactly n, within one paragraph. */
function inlineCode(text: string, from: number, to: number, out: Ranges): void {
  const run = /`+/g;
  run.lastIndex = from;
  for (let m = run.exec(text); m && m.index < to; m = run.exec(text)) {
    const n = m[0].length;
    const open = m.index;
    const para = paragraphEnd(text, open + n, to);
    const close = /`+/g;
    close.lastIndex = open + n;
    let found = -1;
    for (let c = close.exec(text); c && c.index < para; c = close.exec(text)) {
      if (c[0].length === n) {
        found = c.index;
        break;
      }
    }
    if (found < 0) continue;
    out.push(open, found + n);
    run.lastIndex = found + n;
  }
}

/** Start of the next blank line after `from`, or `limit`. Code spans cannot cross one. */
function paragraphEnd(text: string, from: number, limit: number): number {
  const re = /\n[ \t]*\r?\n/g;
  re.lastIndex = from;
  const m = re.exec(text);
  return m && m.index < limit ? m.index : limit;
}

function linkRanges(text: string): Ranges {
  const raw: number[] = [];
  WIKI_RE.lastIndex = 0;
  for (let m = WIKI_RE.exec(text); m; m = WIKI_RE.exec(text)) {
    const inner = m.index + m[0].indexOf('[[') + 2;
    const body = m[1];
    // "\|" separates the alias inside tables.
    const bar = body.search(/\\?\|/);
    raw.push(inner, inner + (bar < 0 ? body.length : bar));
  }
  mdDestinations(text, raw);
  referenceLinks(text, raw);
  for (const re of [AUTOLINK_RE, BARE_URL_RE]) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const dest = m[1] ?? m[0];
      const at = m.index + m[0].lastIndexOf(dest);
      if (dest.length) raw.push(at, at + dest.length);
    }
  }
  return normalize(raw);
}

/** Destinations of inline links and images, up to the parenthesis that closes the link. */
function mdDestinations(text: string, raw: number[]): void {
  MD_LINK_OPEN_RE.lastIndex = 0;
  for (let m = MD_LINK_OPEN_RE.exec(text); m; m = MD_LINK_OPEN_RE.exec(text)) {
    const start = m.index + m[0].length;
    let destination = start;
    while (destination < text.length && /\s/.test(text[destination])) destination++;
    let depth = 0;
    let angle = false;
    let close = -1;
    for (let j = start; j < text.length; j++) {
      const c = text[j];
      if (c === '\\') j++;
      else if (c === '\n' && /^[ \t]*\r?(?:\n|$)/.test(text.slice(j + 1, j + 3))) break;
      else if (c === '<' && j === destination) angle = true;
      else if (angle) {
        if (c === '>') angle = false;
      } else if (c === '(') depth++;
      else if (c === ')') {
        if (!depth) {
          close = j;
          break;
        }
        depth--;
      }
    }
    if (close > start) raw.push(start, close);
  }
}

/** Reference definitions ("[label]: destination") and every "[label]" that refers to a defined label. */
function referenceLinks(text: string, raw: number[]): void {
  const labels = new Set<string>();
  const norm = (l: string) => l.trim().replace(/\s+/g, ' ').toLowerCase();
  REF_DEF_RE.lastIndex = 0;
  for (let m = REF_DEF_RE.exec(text); m; m = REF_DEF_RE.exec(text)) {
    labels.add(norm(m[1]));
    const dest = m.index + m[0].length - m[2].length;
    raw.push(dest, dest + m[2].length);
  }
  if (!labels.size) return;
  BRACKETS_RE.lastIndex = 0;
  for (let m = BRACKETS_RE.exec(text); m; m = BRACKETS_RE.exec(text)) {
    if (labels.has(norm(m[1]))) raw.push(m.index + 1, m.index + 1 + m[1].length);
    // "[text][label]": let the second bracket be found too.
    BRACKETS_RE.lastIndex = m.index + m[0].length;
  }
}

/** Sorts ranges by start and merges overlapping ones. */
function normalize(raw: number[]): Ranges {
  const pairs: [number, number][] = [];
  for (let i = 0; i < raw.length; i += 2) if (raw[i + 1] > raw[i]) pairs.push([raw[i], raw[i + 1]]);
  pairs.sort((a, b) => a[0] - b[0]);
  const out: Ranges = [];
  for (const [s, e] of pairs) {
    const n = out.length;
    if (n && s <= out[n - 1]) out[n - 1] = Math.max(out[n - 1], e);
    else out.push(s, e);
  }
  return out;
}

export function findRegions(text: string): Regions {
  const fm = frontmatterEnd(text);
  return { key: normalize(keyRanges(text, fm)), code: normalize(codeRanges(text, fm)), link: linkRanges(text) };
}

/** True when [s, e) overlaps a range in `r`. A zero-length match counts when it sits strictly inside one. */
export function overlaps(r: Ranges, s: number, e: number): boolean {
  let lo = 0;
  let hi = r.length / 2 - 1;
  // The last range starting before the end of the match (at or before `s` for an empty match).
  const limit = e > s ? e : s + 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (r[mid * 2] < limit) {
      k = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  // Earlier ranges end before range k starts, so only range k can overlap.
  if (k < 0) return false;
  const rs = r[k * 2];
  const re = r[k * 2 + 1];
  return e > s ? re > s : rs < s && re > s;
}
