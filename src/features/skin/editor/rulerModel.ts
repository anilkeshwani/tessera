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

/** Most ticks the ruler draws; a longer outline stays reachable by keyboard. */
export const MAX_VISIBLE_TICKS = 24;
/** Ticks nearer than this many px merge into the higher level. */
export const MIN_VISIBLE_GAP = 6;

function tickGap(height: number, maxTicks = MAX_VISIBLE_TICKS): number {
  return Math.max(MIN_VISIBLE_GAP, Math.floor(height / Math.max(1, maxTicks)));
}

/** Keep the cached outline stable as the caret moves, hiding only ticks near its heading. */
export function currentTicks(base: readonly number[], ys: readonly number[], height: number, current: number): Set<number> {
  if (current < 0 || current >= ys.length) return new Set(base);
  const gap = tickGap(height);
  const shown = new Set(base.filter((i) => Math.abs(ys[i] - ys[current]) >= gap));
  shown.add(current);
  return shown;
}

/**
 * Which ticks to draw. Higher levels (lower numbers) claim their spot first, then document order;
 * a tick is dropped when a drawn one sits within the gap, which grows so at most `maxTicks` fit.
 * `current` (the caret's heading) is always drawn.
 */
export function visibleTicks(
  levels: readonly number[],
  ys: readonly number[],
  height: number,
  current = -1,
  maxTicks = MAX_VISIBLE_TICKS,
): boolean[] {
  const gap = tickGap(height, maxTicks);
  const shown = levels.map(() => false);
  const taken: number[] = [];
  const near = (y: number) => taken.some((t) => Math.abs(t - y) < gap);
  const claim = (i: number) => {
    shown[i] = true;
    taken.push(ys[i]);
  };
  if (current >= 0 && current < levels.length) claim(current);
  const order = levels.map((_, i) => i).sort((a, b) => levels[a] - levels[b] || a - b);
  for (const i of order) if (!shown[i] && !near(ys[i])) claim(i);
  return shown;
}

/** Index of the last heading at or before `pos`, or -1 before the first. */
export function headingAt(headings: readonly HeadingMark[], pos: number): number {
  let lo = 0;
  let hi = headings.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (headings[mid].from <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
