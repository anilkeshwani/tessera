/** Pure logic behind the heading ruler. */

export interface HeadingMark {
  /** Offset of the heading line's start. */
  from: number;
  level: number;
  text: string;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** ATX headings outside frontmatter and code fences, in document order. */
export function scanHeadings(lines: Iterable<string>): HeadingMark[] {
  const out: HeadingMark[] = [];
  let pos = 0;
  let n = 0;
  let fence: string | null = null;
  for (const line of lines) {
    const from = pos;
    pos += line.length + 1;
    n++;
    if (n === 1 && line.trimEnd() === '---') {
      fence = '---';
      continue;
    }
    if (fence === '---') {
      if (line.trimEnd() === '---' || line.trimEnd() === '...') fence = null;
      continue;
    }
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (line.charCodeAt(line.search(/\S/)) !== 35) continue;
    const m = ATX.exec(line);
    if (m) out.push({ from, level: m[1].length, text: (m[2] ?? '').trim() });
  }
  return out;
}

/**
 * Where each heading's tick sits on a ruler `height` px tall: the heading's top in the document
 * scaled to the ruler. Ticks closer than `minGap` to the previous one move down to keep them apart,
 * but never past the ruler's end.
 */
export function tickPositions(tops: readonly number[], docHeight: number, height: number, minGap = 0): number[] {
  if (docHeight <= 0 || height <= 0) return tops.map(() => 0);
  const out: number[] = [];
  let prev = -Infinity;
  for (const t of tops) {
    const y = Math.min(height - 1, Math.max(prev + minGap, Math.round((t / docHeight) * height)));
    out.push(Math.max(0, y));
    prev = y;
  }
  return out;
}
