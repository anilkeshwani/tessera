/** Pure logic behind margin notes: finding footnotes in Markdown source and stacking notes in a column. */
import type { SyntaxNode, Tree } from '@lezer/common';

export interface FootnoteDef {
  label: string;
  /** Text of the definition, continuation lines joined with spaces. */
  text: string;
  /** Offset of the definition's first character (the `[`). */
  from: number;
  /** Offset where the definition's text starts. */
  textFrom: number;
}

const DEF = /^\[\^([^\]\s]+)\]:[ \t]?/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Every `[^label]: text` definition outside code fences, keyed by label; the first one wins, as in
 * reading view. Continuation lines are those indented two or more columns, blank lines allowed between.
 */
export function scanFootnoteDefs(lines: Iterable<string>): Map<string, FootnoteDef> {
  const out = new Map<string, FootnoteDef>();
  let pos = 0;
  let fence: string | null = null;
  let cur: FootnoteDef | null = null;
  let lineNo = 0;
  for (const line of lines) {
    const start = pos;
    pos += line.length + 1;
    lineNo++;
    // Frontmatter is not body text.
    if (lineNo === 1 && line.trimEnd() === '---') fence = '---';
    else if (fence === '---') {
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
      cur = null;
      continue;
    }
    const m = DEF.exec(line);
    if (m) {
      cur = out.has(m[1]) ? null : { label: m[1], text: line.slice(m[0].length).trim(), from: start, textFrom: start + m[0].length };
      if (cur) out.set(cur.label, cur);
      continue;
    }
    if (cur && /^(?: {2,}|\t)\S/.test(line)) cur.text = `${cur.text} ${line.trim()}`.trim();
    else if (line.trim()) cur = null;
  }
  return out;
}

export interface FootnoteRef {
  /** The definition's label, or null for an inline footnote `^[text]`. */
  label: string | null;
  /** Offset of the reference in the document. */
  pos: number;
  /** An inline footnote's own text. */
  text?: string;
}

const REF = /\[\^([^\]\s]+)\](?!:)|\^\[([^\]]*)\]/g;

/**
 * References in `text`, which starts at document offset `offset`. A `[^label]` counts only when its
 * label has a definition; a definition's own label at the start of a line is not a reference.
 */
export function findFootnoteRefs(text: string, offset: number, defs: ReadonlyMap<string, unknown>, tree?: Tree): FootnoteRef[] {
  const out: FootnoteRef[] = [];
  REF.lastIndex = 0;
  for (let m = REF.exec(text); m; m = REF.exec(text)) {
    let code = false;
    for (let node: SyntaxNode | null = tree?.resolveInner(offset + m.index, 1) ?? null; node; node = node.parent) {
      if (node.name === 'InlineCode' || node.name === 'FencedCode' || node.name === 'CodeBlock') {
        code = true;
        break;
      }
    }
    if (code) continue;
    if (m[1] !== undefined) {
      if (defs.has(m[1])) out.push({ label: m[1], pos: offset + m.index });
    } else if (m[2].trim()) out.push({ label: null, pos: offset + m.index, text: m[2].trim() });
  }
  return out;
}

/**
 * Reading view numbers footnotes 1, 2, 3 in the order their first reference appears. Returns the
 * label (or inline text) of each number, so a rendered `<sup>` can be matched to its source text.
 */
export function footnoteOrder(source: string): { label: string | null; text: string }[] {
  const lines = source.split('\n');
  const defs = scanFootnoteDefs(lines);
  const seen = new Set<string>();
  const out: { label: string | null; text: string }[] = [];
  let offset = 0;
  for (const line of lines) {
    const body = DEF.test(line) ? line.slice(DEF.exec(line)![0].length) : line;
    for (const r of findFootnoteRefs(body, offset, defs)) {
      if (r.label === null) out.push({ label: null, text: r.text ?? '' });
      else if (!seen.has(r.label)) {
        seen.add(r.label);
        out.push({ label: r.label, text: defs.get(r.label)!.text });
      }
    }
    offset += line.length + 1;
  }
  return out;
}

/** Markdown inline syntax reduced to its reading text: links show their label, emphasis marks go. */
export function plainInline(md: string): string {
  return md
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/!?\[\[([^\]]+)\]\]/g, (_m, t: string) => t.replace(/#\^?/, ' > '))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\^[^\]\s]+\]/g, '')
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export interface Stackable {
  /** Where the note wants its top: the top of the line that references it. */
  want: number;
  /** The note's height, 0 while unmeasured. */
  height: number;
}

/**
 * Places notes in a column: each at its wanted top unless the note above reaches it, in which
 * case it moves down to sit `gap` below. `floor` is the first free position (below the properties).
 */
export function stackNotes(notes: readonly Stackable[], floor: number, gap: number): number[] {
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].want - notes[b].want || a - b);
  const tops = new Array<number>(notes.length);
  let next = floor;
  for (const i of order) {
    const top = Math.max(notes[i].want, next);
    tops[i] = top;
    next = top + notes[i].height + gap;
  }
  return tops;
}
