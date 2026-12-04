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

const LEADING = /^(?:\s*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[.\][ \t]+)?|\d+[.)][ \t]+))+/;
// Each alternative captures the visible text: wikilink (target, heading, alias), Markdown link or image, emphasis marks, code ticks.
const INLINE = /!?\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]|!?\[([^\]]*)\]\([^)]*\)|(\*\*|__|~~|==)|`/g;

/** Strips Markdown syntax from one line and records where every original offset lands. */
export function plainWithMap(line: string): PlainText {
  const map = new Int32Array(line.length + 1);
  let out = '';
  let pos = 0;
  const lead = LEADING.exec(line);
  const skip = lead ? lead[0].length : 0;
  for (; pos < skip; pos++) map[pos] = 0;
  INLINE.lastIndex = skip;
  const copy = (to: number) => {
    for (; pos < to; pos++) {
      map[pos] = out.length;
      out += line[pos];
    }
  };
  for (let m = INLINE.exec(line); m; m = INLINE.exec(line)) {
    copy(m.index);
    const end = m.index + m[0].length;
    let visible = '';
    if (m[0].startsWith('[[') || m[0].startsWith('![[')) visible = m[3] ?? (m[1] + (m[2] ?? ''));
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
export function plainText(line: string): string {
  return plainWithMap(line).text;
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
export function snippetOf(line: string, ranges: readonly [number, number][], lead = 48, tail = 120): Snippet {
  const { text, map } = plainWithMap(line);
  const mapped = ranges.map(([s, e]): [number, number] => [map[Math.min(s, line.length)], map[Math.min(e, line.length)]]).filter(([s, e]) => e > s || s < text.length);
  const [hs, he] = mapped[0] ?? [0, 0];
  let from = Math.max(0, hs - lead);
  // Start at a word boundary when one is close, so the cut does not split a word.
  if (from > 0) {
    const sp = text.indexOf(' ', from);
    if (sp >= 0 && sp < hs) from = sp + 1;
  }
  const to = Math.min(text.length, he + tail);
  const pre = (from > 0 ? '…' : '') + text.slice(from, hs);
  const post = text.slice(he, to) + (to < text.length ? '…' : '');
  const rest = mapped.slice(1).map(([s, e]): [number, number] => [s - he, Math.min(e, to) - he]).filter(([s, e]) => s >= 0 && s < post.length && e > s);
  return { pre, hit: text.slice(hs, he), post, ranges: rest };
}

/** The text around `[start, end)` of `line`, plain, for backlink contexts. */
export function contextOf(line: string, start: number, end: number, lead = 60, tail = 90): { before: string; hit: string; after: string } {
  const s = snippetOf(line, [[start, end]], lead, tail);
  return { before: s.pre, hit: s.hit, after: s.post };
}
