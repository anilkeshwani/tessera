import { parseMarkdown } from '@/core/metadata/parse';
import type { HeadingRef } from '@/core/metadata/types';

export interface SectionRange {
  start: number;
  end: number;
}

/** Heading line through the text before the next heading of the same or a higher level, or the end of the file. */
export function sectionRange(headings: HeadingRef[], index: number, textLength: number): SectionRange {
  const h = headings[index];
  for (let i = index + 1; i < headings.length; i++) {
    if (headings[i].level <= h.level) return { start: h.pos.start, end: headings[i].pos.start };
  }
  return { start: h.pos.start, end: textLength };
}

export type DropPosition = 'before' | 'after';

/**
 * Moves the section of heading `from` next to heading `to`: before the target heading, or after
 * the target's whole section. Returns null when the move is a no-op or would drop a section into itself.
 */
export function moveSection(text: string, from: number, to: number, position: DropPosition): string | null {
  // Work on newline-terminated text so every section is a whole number of lines.
  const hadFinalNewline = text.endsWith('\n');
  const src0 = hadFinalNewline ? text : `${text}\n`;
  const headings = parseMarkdown(src0).headings;
  if (from === to || !headings[from] || !headings[to]) return null;
  const src = sectionRange(headings, from, src0.length);
  const target = sectionRange(headings, to, src0.length);
  if (target.start >= src.start && target.start < src.end) return null;
  const at = position === 'before' ? target.start : target.end;
  if (at === src.start || at === src.end) return null;

  const moved = src0.slice(src.start, src.end);
  const rest = src0.slice(0, src.start) + src0.slice(src.end);
  const insert = at > src.start ? at - moved.length : at;
  const out = rest.slice(0, insert) + moved + rest.slice(insert);
  return hadFinalNewline ? out : out.replace(/\n$/, '');
}

/**
 * The nearest heading of the same level under the same parent, before (`-1`) or after (`1`) the
 * heading at `index`. Null at either end of the sibling run.
 */
export function siblingIndex(headings: HeadingRef[], index: number, dir: -1 | 1): number | null {
  const level = headings[index].level;
  for (let i = index + dir; i >= 0 && i < headings.length; i += dir) {
    if (headings[i].level < level) return null;
    if (headings[i].level === level) return i;
  }
  return null;
}

/** Index of the last heading inside the subtree of heading `index` (itself when it has no children). */
export function subtreeEnd(headings: HeadingRef[], index: number): number {
  let end = index;
  for (let i = index + 1; i < headings.length && headings[i].level > headings[index].level; i++) end = i;
  return end;
}

export interface OutlineNode {
  index: number;
  heading: string;
  level: number;
  line: number;
  /** Stable across edits that do not touch this heading: level, text and occurrence count. */
  key: string;
  depth: number;
  hasChildren: boolean;
}

/** Headings with their nesting depth and whether each has sub-headings. */
export function outlineNodes(headings: HeadingRef[]): OutlineNode[] {
  const seen = new Map<string, number>();
  const stack: number[] = [];
  const out: OutlineNode[] = [];
  headings.forEach((h, index) => {
    while (stack.length && headings[stack[stack.length - 1]].level >= h.level) stack.pop();
    const base = `${h.level}:${h.heading}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ index, heading: h.heading, level: h.level, line: h.pos.line, key: `${base}#${n}`, depth: stack.length, hasChildren: false });
    stack.push(index);
  });
  for (let i = 0; i + 1 < out.length; i++) if (out[i + 1].depth > out[i].depth) out[i].hasChildren = true;
  return out;
}

/** Rows to show: collapsed nodes hide their subtree; a filter keeps matches and their ancestors, expanded. */
export function visibleOutline(nodes: OutlineNode[], collapsed: ReadonlySet<string>, filter: string): OutlineNode[] {
  const q = filter.trim().toLowerCase();
  if (q) {
    const keep = new Set<number>();
    nodes.forEach((n, i) => {
      if (!n.heading.toLowerCase().includes(q)) return;
      keep.add(i);
      let depth = n.depth;
      for (let j = i - 1; j >= 0 && depth > 0; j--) {
        if (nodes[j].depth < depth) {
          keep.add(j);
          depth = nodes[j].depth;
        }
      }
    });
    return nodes.filter((_, i) => keep.has(i));
  }
  const out: OutlineNode[] = [];
  let hideBelow = Infinity;
  for (const n of nodes) {
    if (n.depth > hideBelow) continue;
    hideBelow = Infinity;
    out.push(n);
    if (collapsed.has(n.key) && n.hasChildren) hideBelow = n.depth;
  }
  return out;
}

/** The heading whose section contains `line`: the last heading at or above it. -1 before the first heading. */
export function headingAtLine(headings: HeadingRef[], line: number): number {
  let lo = 0;
  let hi = headings.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headings[mid].pos.line <= line) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
