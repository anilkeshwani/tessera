import { splitFrontmatter } from '@/core/frontmatter';
import { encodeMarkdownLinkPath, linkPathSpan } from '@/core/links';
import type { LinkRef } from '@/core/metadata/types';
import { formatDate } from '../shared/dates';

export interface ExtractVars {
  content: string;
  fromTitle: string;
  newTitle: string;
  date: Date;
  dateFormat: string;
}

const VAR = /\{\{\s*(content|fromTitle|newTitle|date)\s*(?::([^}]*))?\}\}/g;

/** Expands the extraction template. `content` is inserted verbatim, so its own braces are not re-expanded. */
export function applyExtractTemplate(template: string, v: ExtractVars): string {
  return template.replace(VAR, (_m, name: string, fmt: string | undefined) => {
    if (name === 'content') return v.content;
    if (name === 'fromTitle') return v.fromTitle;
    if (name === 'newTitle') return v.newTitle;
    return formatDate(v.date, fmt?.trim() || v.dateFormat);
  });
}

export interface Section {
  heading: string;
  level: number;
  /** Zero-based first line (the heading) and last line (inclusive) of the section. */
  startLine: number;
  endLine: number;
}

interface HeadingLine {
  line: number;
  level: number;
  text: string;
}

/** ATX headings outside fenced code and frontmatter. */
export function scanHeadings(text: string): HeadingLine[] {
  const lines = text.split('\n');
  const out: HeadingLine[] = [];
  let first = 0;
  const fm = splitFrontmatter(text);
  if (fm.yaml !== null) first = text.slice(0, fm.bodyStart).split('\n').length - 1;
  let fence: { ch: string; len: number } | null = null;
  for (let i = first; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = { ch: f[1][0], len: f[1].length };
      else if (f[1][0] === fence.ch && f[1].length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (h) out.push({ line: i, level: h[1].length, text: h[2].trim() });
  }
  return out;
}

/** The section of the nearest heading at or above `line`, through the line before the next heading of the same or a higher level. */
export function sectionAtLine(text: string, line: number): Section | null {
  const hs = scanHeadings(text);
  let idx = -1;
  for (let i = 0; i < hs.length; i++) if (hs[i].line <= line) idx = i;
  if (idx < 0) return null;
  const h = hs[idx];
  const total = text.split('\n').length;
  let end = total - 1;
  for (let i = idx + 1; i < hs.length; i++) {
    if (hs[i].level <= h.level) {
      end = hs[i].line - 1;
      break;
    }
  }
  return { heading: h.text, level: h.level, startLine: h.line, endLine: end };
}

/** Replaces whole lines `startLine..endLine` of `text` and returns the new text plus the removed lines. */
export function replaceLines(text: string, startLine: number, endLine: number, replacement: string): { text: string; removed: string } {
  const lines = text.split('\n');
  const removed = lines.slice(startLine, endLine + 1).join('\n');
  lines.splice(startLine, endLine - startLine + 1, ...(replacement === '' ? [] : replacement.split('\n')));
  return { text: lines.join('\n'), removed };
}

/** Section text with its heading line dropped and surrounding blank lines trimmed. */
export function sectionBody(sectionText: string): string {
  const nl = sectionText.indexOf('\n');
  return (nl < 0 ? '' : sectionText.slice(nl + 1)).replace(/^\s*\n/, '').replace(/\s+$/, '');
}

/** Appends `addition` to a note with one blank line between them. */
export function appendBlock(existing: string, addition: string): string {
  const add = addition.replace(/^\n+/, '').replace(/\s+$/, '');
  if (!add) return existing;
  const base = existing.replace(/\s+$/, '');
  return base ? `${base}\n\n${add}\n` : `${add}\n`;
}

/** Rewrites the target path inside a link's source text, keeping subpath, alias and style. */
export function retargetLink(original: string, markdown: boolean, newLinkpath: string): string {
  const span = linkPathSpan(original, markdown);
  if (!span) return original;
  const written = markdown ? (span.angle ? newLinkpath : encodeMarkdownLinkPath(newLinkpath)) : newLinkpath;
  return original.slice(0, span.start) + written + original.slice(span.end);
}

/**
 * Points every link in `refs` at a new target. `pathFor` returns the link path to write for a
 * ref. Edits apply from the end so offsets stay valid; a ref whose text moved is searched for.
 * Returns the new text and how many links changed.
 */
export function redirectLinks(text: string, refs: LinkRef[], pathFor: (ref: LinkRef) => string): { text: string; count: number } {
  const edits: { start: number; end: number; insert: string }[] = [];
  const taken: [number, number][] = [];
  const free = (s: number, e: number) => !taken.some(([a, b]) => s < b && e > a);
  const sorted = [...refs].sort((a, b) => a.pos.start - b.pos.start);
  for (const ref of sorted) {
    const next = retargetLink(ref.original, ref.markdown, pathFor(ref));
    if (next === ref.original) continue;
    let start = -1;
    if (!ref.frontmatterKey && text.slice(ref.pos.start, ref.pos.end) === ref.original) start = ref.pos.start;
    else {
      for (let i = text.indexOf(ref.original); i >= 0; i = text.indexOf(ref.original, i + 1)) {
        if (free(i, i + ref.original.length)) {
          start = i;
          break;
        }
      }
    }
    if (start < 0 || !free(start, start + ref.original.length)) continue;
    taken.push([start, start + ref.original.length]);
    edits.push({ start, end: start + ref.original.length, insert: next });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.insert + out.slice(e.end);
  return { text: out, count: edits.length };
}
