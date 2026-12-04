import type { DiffHunk, FileDiff } from '@/core/git/patchTypes';
import { scanHeadings } from './rulerModel';
import './diffCards.css';

const ATX = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Heading text of a Markdown line, or null; trailing `#` marks and inline marks are dropped. */
function headingOf(line: string): string | null {
  const m = ATX.exec(line);
  return m ? m[1].replace(/[*_`]/g, '').trim() || null : null;
}

/**
 * The new-side lines the diff shows for a file, by line number, up to (not including) `before`.
 * A line inside a fence that opened in a shown line is skipped.
 */
function shownLinesBefore(file: FileDiff, hunkIndex: number, before: number): Map<number, string> {
  const out = new Map<number, string>();
  file.hunks.forEach((h, i) => {
    if (i > hunkIndex) return;
    let fence: string | null = null;
    for (const l of h.lines) {
      if (l.kind === 'del' || l.newLine === null || l.newLine >= before) continue;
      const f = FENCE.exec(l.text);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
        continue;
      }
      if (f) {
        fence = f[1];
        continue;
      }
      out.set(l.newLine, l.text);
    }
  });
  return out;
}

/** New-side line number of the hunk's first change, or its first line when it only removes. */
function firstChangeLine(h: DiffHunk): number {
  let lastNew = h.newStart;
  for (const l of h.lines) {
    if (l.kind !== 'context') return l.kind === 'add' && l.newLine !== null ? l.newLine : lastNew + (l.kind === 'del' ? 1 : 0);
    if (l.newLine !== null) lastNew = l.newLine;
  }
  return h.newStart;
}

/**
 * Card titles for a file's hunks: the nearest Markdown heading above each hunk's first change.
 * `newText`, the file's new side when known, finds headings outside the diff; without it only lines
 * the diff shows are searched. Other files, and hunks with no heading above, use git's section text.
 */
export function hunkTitles(file: FileDiff, newText?: string | null): string[] {
  const path = file.newPath ?? file.oldPath ?? '';
  const markdown = /\.(md|markdown|mdx)$/i.test(path);
  const all = markdown && newText != null ? scanHeadings(newText.split('\n')) : null;
  const lineStarts: number[] = [];
  if (all && newText != null) {
    let p = 0;
    for (const line of newText.split('\n')) {
      lineStarts.push(p);
      p += line.length + 1;
    }
  }
  return file.hunks.map((h, i) => {
    const fallback = h.section.trim();
    if (!markdown) return fallback;
    const at = firstChangeLine(h);
    if (all) {
      // Headings are offsets; line n starts at lineStarts[n - 1].
      const limit = lineStarts[at - 1] ?? Infinity;
      let title: string | null = null;
      for (const x of all) {
        if (x.from >= limit) break;
        title = x.text || title;
      }
      if (title) return title;
    }
    let best = -1;
    let title: string | null = null;
    for (const [n, text] of shownLinesBefore(file, i, at)) {
      const t = headingOf(text);
      if (t && n > best) {
        best = n;
        title = t;
      }
    }
    return title ?? fallback;
  });
}
