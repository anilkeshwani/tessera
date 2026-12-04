import type { Edit } from './plan';

/**
 * Replace works in one coordinate system: the note with "\n" line breaks, as the editor holds it.
 * A note read from disk may use "\r\n"; `toLF` gives its "\n" form and a map back to the bytes on
 * disk, so edits found in "\n" offsets land on the original text with its line endings intact.
 */
export interface LfText {
  /** The text with every "\r\n" turned into "\n". */
  lf: string;
  /** "\n" offsets of the line breaks that were "\r\n", ascending. */
  crlf: number[];
  /** The break that new lines in replacements get: "\r\n" when most of the note uses it. */
  eol: '\n' | '\r\n';
}

export function toLF(text: string): LfText {
  if (!text.includes('\r\n')) return { lf: text, crlf: [], eol: '\n' };
  const crlf: number[] = [];
  let removed = 0;
  for (let i = text.indexOf('\r\n'); i >= 0; i = text.indexOf('\r\n', i + 2)) {
    crlf.push(i - removed);
    removed++;
  }
  const lf = text.replace(/\r\n/g, '\n');
  const lone = (lf.match(/\n/g)?.length ?? 0) - crlf.length;
  return { lf, crlf, eol: crlf.length >= lone ? '\r\n' : '\n' };
}

/** The original offset of "\n" offset `pos`. An offset at a "\r\n" break maps to before the "\r". */
export function toSource(t: LfText, pos: number): number {
  let lo = 0;
  let hi = t.crlf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t.crlf[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  return pos + lo;
}

/** `edits` in "\n" offsets, moved onto the original text. Inserted line breaks follow the note. */
export function editsToSource(t: LfText, edits: readonly Edit[]): Edit[] {
  if (!t.crlf.length) return edits.slice();
  return edits.map((e) => ({ from: toSource(t, e.from), to: toSource(t, e.to), insert: t.eol === '\r\n' ? e.insert.replace(/\r?\n/g, '\r\n') : e.insert }));
}
