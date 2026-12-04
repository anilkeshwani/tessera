/**
 * Plain-text snippets for result rows. A match line comes from the note source, so it can hold
 * list markers, heading hashes, wikilinks and emphasis. The snippet shows what those render to and
 * keeps the match highlight on the right characters.
 */

export interface PlainText {
  text: string;
  /** `map[i]` is the offset in `text` of original offset `i`; it has `original.length + 1` entries. */
  map: Int32Array;
}

export type LinkText = (path: string, subpath: string, alias?: string) => string | undefined;

const LEADING = /^(?:\s*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[.\][ \t]+)?|\d+[.)][ \t]+))+/;
// Each alternative captures the visible text: wikilink (target, heading, alias), Markdown link or image, emphasis marks, code ticks.
const INLINE = /!?\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]|!?\[([^\]]*)\]\([^)]*\)|(\*\*|__|~~|==)|`/g;

const INLINE_FOOTNOTES = new RegExp(`${INLINE.source}|\\[\\^[^\\]]*\\]`, 'g');

/**
 * Strips Markdown syntax from one line and records where every original offset lands. With
 * `footnotes`, footnote references such as `[^note]` are dropped as well, except one that a range
 * in `keep` touches, so a hit inside a reference stays visible.
 */
export function plainWithMap(line: string, footnotes = false, keep: readonly [number, number][] = [], linkText?: LinkText): PlainText {
  const re = footnotes ? INLINE_FOOTNOTES : INLINE;
  const map = new Int32Array(line.length + 1);
  let out = '';
  let pos = 0;
  const lead = LEADING.exec(line);
  const skip = lead ? lead[0].length : 0;
  for (; pos < skip; pos++) map[pos] = 0;
  re.lastIndex = skip;
  const copy = (to: number) => {
    for (; pos < to; pos++) {
      map[pos] = out.length;
      out += line[pos];
    }
  };
  for (let m = re.exec(line); m; m = re.exec(line)) {
    copy(m.index);
    const end = m.index + m[0].length;
    if (m[0].startsWith('[^') && keep.some(([s, e]) => s < end && e > m.index)) {
      copy(end);
      continue;
    }
    let visible = '';
    if (m[0].startsWith('[[') || m[0].startsWith('![[')) visible = linkText?.(m[1], m[2] ?? '', m[3]) ?? m[3] ?? (m[1] + (m[2] ?? ''));
    else if (m[4] !== undefined) visible = m[4];
    const at = out.length;
    out += visible;
    // Characters of a rewritten token land at its start; its end lands after the visible text.
    for (; pos < end; pos++) map[pos] = at;
    map[end] = out.length;
  }
  copy(line.length);
  map[line.length] = out.length;
  return { text: out, map };
}

/** Plain text of a whole line. */
export function plainText(line: string, linkText?: LinkText): string {
  return plainWithMap(line, false, [], linkText).text;
}

export interface Snippet {
  /** Text before the first hit, cut to `lead` characters with a leading ellipsis when longer. */
  pre: string;
  /** The first hit. */
  hit: string;
  /** Text after the first hit, cut to `tail` characters; later hits are listed in `ranges`. */
  post: string;
  /** Highlight ranges inside `post`, from later hits on the same line. */
  ranges: [number, number][];
}

/**
 * Cuts a line around its first hit: up to `lead` characters before it and `tail` after it, with
 * ellipses where text was dropped. Offsets in `ranges` are in the original line.
 */
export function snippetOf(line: string, ranges: readonly [number, number][], lead = 48, tail = 120, footnotes = false, linkText?: LinkText): Snippet {
  const { text, map } = plainWithMap(line, footnotes, ranges, linkText);
  const mapped = ranges.map(([s, e]): [number, number] => [map[Math.min(s, line.length)], map[Math.min(e, line.length)]]).filter(([s, e]) => e > s || s < text.length);
  const [hs, he] = mapped[0] ?? [0, 0];
  let from = Math.max(0, hs - lead);
  // Start at a word boundary when one is close, so the cut does not split a word.
  if (from > 0) {
    const sp = text.indexOf(' ', from);
    if (sp >= 0 && sp < hs) from = sp + 1;
    else if (isLowSurrogate(text, from)) from++;
  }
  let to = Math.min(text.length, he + tail);
  if (to < text.length && isLowSurrogate(text, to)) to--;
  const pre = (from > 0 ? '…' : '') + text.slice(from, hs);
  const post = text.slice(he, to) + (to < text.length ? '…' : '');
  const rest = mapped.slice(1).map(([s, e]): [number, number] => [s - he, Math.min(e, to) - he]).filter(([s, e]) => s >= 0 && s < post.length && e > s);
  return { pre, hit: text.slice(hs, he), post, ranges: rest };
}

/** True when `i` falls between the two halves of a surrogate pair, where a cut would break a character. */
function isLowSurrogate(text: string, i: number): boolean {
  const c = text.charCodeAt(i);
  const p = text.charCodeAt(i - 1);
  return c >= 0xdc00 && c <= 0xdfff && p >= 0xd800 && p <= 0xdbff;
}

/** Characters kept on each side of the hit in a concordance line; the pane clips what does not fit. */
export const CONCORDANCE_LEAD = 90;
export const CONCORDANCE_TAIL = 140;

/**
 * Splits a line for a concordance row: the text left of the first hit, the hit and the text right
 * of it. The left side keeps its end and the pane clips it at its start, so the hit can sit in one
 * column for every row.
 */
export function concordanceOf(line: string, ranges: readonly [number, number][]): Snippet {
  // Words of one query matched side by side ("storm damage") read as one hit in the hit column.
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s >= last[1] && /^[\s-]{0,2}$/.test(line.slice(last[1], s))) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return snippetOf(line, merged, CONCORDANCE_LEAD, CONCORDANCE_TAIL, true);
}

/** The text around `[start, end)` of `line`, plain, for backlink contexts. */
export function contextOf(line: string, start: number, end: number, lead = 60, tail = 90, linkText?: LinkText): { before: string; hit: string; after: string } {
  const s = snippetOf(line, [[start, end]], lead, tail, false, linkText);
  return { before: s.pre, hit: s.hit, after: s.post };
}

/**
 * The source line around [start, end) of `text`, unrendered, for previews that must show the exact
 * characters a change touches. `pre` and `post` are cut to `lead` and `tail` characters with
 * ellipses; `line` is zero-based.
 */
export function sourceSnippet(text: string, start: number, end: number, lead = 60, tail = 120): { pre: string; hit: string; post: string; line: number } {
  const ls = text.lastIndexOf('\n', start - 1) + 1;
  let le = text.indexOf('\n', end);
  if (le < 0) le = text.length;
  if (le > ls && text.charCodeAt(le - 1) === 13) le--;
  const hitEnd = Math.min(end, Math.max(le, start));
  let from = Math.max(ls, start - lead);
  if (from > ls && isLowSurrogate(text, from)) from++;
  // List, task, quote and heading markers before the hit are left out, as search snippets leave them out.
  if (from === ls) from += LEADING.exec(text.slice(ls, start))?.[0].length ?? 0;
  let to = Math.min(le, hitEnd + tail);
  if (to < le && isLowSurrogate(text, to)) to--;
  let line = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < start; i = text.indexOf('\n', i + 1)) line++;
  const pre = (from > ls ? '…' : '') + text.slice(from, start).replace(/^[ \t]+/, from > ls ? '' : '');
  // A hit across lines shows its first line, with a return sign where it continues.
  const hit = end > le ? text.slice(start, le) + ' ⏎' : text.slice(start, end);
  return { pre, hit, post: text.slice(hitEnd, to) + (to < le ? '…' : ''), line };
}
