import { diffLines, splitLines, type Hunk as Change } from '@/core/sync/diff3';

const CONTEXT = 3;

export interface HunkLine {
  kind: 'context' | 'add' | 'del';
  /** With its terminator, so a missing final newline and "\r\n" stay visible to callers. */
  text: string;
  /** One-based, set where the line exists on that side. */
  oldLine?: number;
  newLine?: number;
}

export interface Hunk {
  /** Zero-based first line and line count on each side, context included. */
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  oldText: string;
  newText: string;
  lines: HunkLine[];
}

export function buildHunks(before: string, after: string): Hunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const groups: Change[][] = [];
  for (const change of diffLines(a, b)) {
    const last = groups.at(-1);
    if (last && change.aStart - last[last.length - 1].aEnd <= 2 * CONTEXT) last.push(change);
    else groups.push([change]);
  }
  return groups.map((group) => {
    const first = group[0];
    const end = group[group.length - 1];
    const oldStart = Math.max(0, first.aStart - CONTEXT);
    const oldEnd = Math.min(a.length, end.aEnd + CONTEXT);
    const newStart = first.bStart - (first.aStart - oldStart);
    const newEnd = end.bEnd + (oldEnd - end.aEnd);
    const lines: HunkLine[] = [];
    let i = oldStart;
    let j = newStart;
    const context = (until: number) => {
      while (i < until) lines.push({ kind: 'context', text: a[i], oldLine: ++i, newLine: ++j });
    };
    for (const c of group) {
      context(c.aStart);
      while (i < c.aEnd) lines.push({ kind: 'del', text: a[i], oldLine: ++i });
      while (j < c.bEnd) lines.push({ kind: 'add', text: b[j], newLine: ++j });
    }
    context(oldEnd);
    return {
      oldStart,
      oldCount: oldEnd - oldStart,
      newStart,
      newCount: newEnd - newStart,
      oldText: a.slice(oldStart, oldEnd).join(''),
      newText: b.slice(newStart, newEnd).join(''),
      lines,
    };
  });
}

/** True while `text` still holds the hunk's new side, byte for byte, where the diff saw it. */
export function hunkMatches(text: string, hunk: Hunk): boolean {
  // An empty new side means the whole file was empty; any position would otherwise match it.
  if (!hunk.newText) return text === '';
  return splitLines(text).slice(hunk.newStart, hunk.newStart + hunk.newCount).join('') === hunk.newText;
}

/** Puts the hunk's old lines back into `after`. Check `hunkMatches` first when `after` may have changed. */
export function revertHunk(after: string, hunk: Hunk): string {
  const lines = splitLines(after);
  return lines.slice(0, hunk.newStart).join('') + hunk.oldText + lines.slice(hunk.newStart + hunk.newCount).join('');
}

/** A NUL or a replacement character means the decode lost bytes, so writing the text back would corrupt the file. */
export const isText = (text: string): boolean => !text.includes('\0') && !text.includes('\uFFFD');
