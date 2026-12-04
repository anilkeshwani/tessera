import type { Text } from '@codemirror/state';
import type { LineHunk } from './lineDiff';

const CONTEXT = 3;

/**
 * A unified diff of one hunk against the index text, for `applyPatch` with target 'index'. The
 * context lines come from the old side, which is what the index holds. The caller must check that both
 * texts end with a newline, because the patch carries no "No newline" markers.
 */
export function hunkPatch(path: string, baseLines: readonly string[], newLines: readonly string[], h: LineHunk): string {
  const before = Math.min(CONTEXT, h.oldStart);
  const after = Math.min(CONTEXT, baseLines.length - (h.oldStart + h.oldCount));
  const oldTotal = before + h.oldCount + after;
  const newTotal = before + h.newCount + after;
  const start = oldTotal === 0 ? h.oldStart : h.oldStart - before + 1;
  const body: string[] = [];
  for (let i = h.oldStart - before; i < h.oldStart; i++) body.push(` ${baseLines[i]}`);
  for (let i = 0; i < h.oldCount; i++) body.push(`-${baseLines[h.oldStart + i]}`);
  for (let i = 0; i < h.newCount; i++) body.push(`+${newLines[h.newStart + i]}`);
  for (let i = 0; i < after; i++) body.push(` ${baseLines[h.oldStart + h.oldCount + i]}`);
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -${start},${oldTotal} +${start},${newTotal} @@`, ...body, ''].join('\n');
}

export interface Replacement {
  from: number;
  to: number;
  insert: string;
}

/** The edit that puts the old text of a hunk back into the document. */
export function revertReplacement(doc: Text, baseLines: readonly string[], h: LineHunk): Replacement {
  const old = baseLines.slice(h.oldStart, h.oldStart + h.oldCount).join('\n');
  const lastReal = doc.lines;
  if (h.newCount === 0) {
    // Pure deletion: put the old lines back before the line that now follows them.
    if (h.newStart + 1 <= lastReal) {
      const at = doc.line(h.newStart + 1).from;
      return { from: at, to: at, insert: `${old}\n` };
    }
    return { from: doc.length, to: doc.length, insert: `\n${old}` };
  }
  const first = doc.line(h.newStart + 1);
  const last = doc.line(Math.min(lastReal, h.newStart + h.newCount));
  if (h.oldCount === 0) {
    // Pure addition: remove the lines together with one line break.
    if (last.to < doc.length) return { from: first.from, to: last.to + 1, insert: '' };
    return { from: Math.max(0, first.from - 1), to: last.to, insert: '' };
  }
  return { from: first.from, to: last.to, insert: old };
}
