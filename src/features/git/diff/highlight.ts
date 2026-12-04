import type { Language } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags as t, type Highlighter } from '@lezer/highlight';
import type { FileDiff } from '@/core/git/patchTypes';
import { isMarkdownPath } from './model';

/** [from, to, classes] within one line. */
export type Span = [number, number, string];
/** Spans per hunk, per line of `hunk.lines`. */
export type FileSpans = Span[][][];

/** Sides longer than this are shown without syntax colors. */
const MAX_CHARS = 400_000;

let highlighter: Highlighter | null = null;

/**
 * Markdown tags get diff-specific classes that color without changing size or font, so every row
 * keeps the monospace grid; code tags reuse the app's tok-* palette.
 */
async function getHighlighter(): Promise<Highlighter> {
  if (highlighter) return highlighter;
  const { mdTags } = await import('@/editor/syntax/obsidian');
  highlighter = tagHighlighter([
    { tag: t.heading, class: 'gd-t-heading' },
    { tag: t.strong, class: 'gd-t-strong' },
    { tag: t.emphasis, class: 'gd-t-em' },
    { tag: t.strikethrough, class: 'gd-t-strike' },
    { tag: [t.link, mdTags.wikilink, mdTags.embed, mdTags.tag, mdTags.footnote], class: 'gd-t-link' },
    { tag: t.url, class: 'gd-t-url' },
    { tag: t.monospace, class: 'gd-t-code' },
    { tag: [t.processingInstruction, t.contentSeparator, mdTags.blockId], class: 'gd-t-mark' },
    { tag: t.quote, class: 'gd-t-quote' },
    { tag: [mdTags.comment, t.meta], class: 'gd-t-comment' },
    { tag: mdTags.math, class: 'gd-t-math' },
    { tag: mdTags.highlight, class: 'gd-t-hl' },
    { tag: t.keyword, class: 'tok-keyword' },
    { tag: [t.string, t.docString], class: 'tok-string' },
    { tag: [t.number, t.integer, t.float], class: 'tok-number' },
    { tag: [t.bool, t.atom, t.null], class: 'tok-atom' },
    { tag: [t.regexp, t.escape, t.character], class: 'tok-regexp' },
    { tag: [t.lineComment, t.blockComment, t.docComment], class: 'tok-comment' },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName)], class: 'tok-function' },
    { tag: t.propertyName, class: 'tok-propertyName' },
    { tag: [t.typeName, t.className, t.namespace, t.macroName], class: 'tok-typeName' },
    { tag: t.tagName, class: 'tok-tagName' },
    { tag: t.attributeName, class: 'tok-attributeName' },
    { tag: t.attributeValue, class: 'tok-attributeValue' },
    { tag: [t.operator, t.punctuation, t.bracket, t.separator], class: 'tok-operator' },
  ]);
  return highlighter;
}

const languages = new Map<string, Promise<Language | null>>();

/** The language for a path, loaded on first use: the editor's Markdown for notes, language-data otherwise. */
export function languageFor(path: string): Promise<Language | null> {
  const key = isMarkdownPath(path) ? '.md' : path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  let p = languages.get(key);
  if (!p) {
    p = (async () => {
      if (key === '.md') return (await import('@/editor/cm/language')).markdownSupport().language;
      const [{ languages: list }, { LanguageDescription }] = await Promise.all([import('@codemirror/language-data'), import('@codemirror/language')]);
      const desc = LanguageDescription.matchFilename(list, key);
      return desc ? (await desc.load()).language : null;
    })().catch(() => null);
    languages.set(key, p);
  }
  return p;
}

/** Highlights one side's text and returns the spans of each of its lines. */
function highlightSide(language: Language, hl: Highlighter, lines: string[]): Span[][] {
  const text = lines.join('\n');
  const starts = new Int32Array(lines.length + 1);
  for (let i = 0; i < lines.length; i++) starts[i + 1] = starts[i] + lines[i].length + 1;
  const out: Span[][] = lines.map(() => []);
  const tree = language.parser.parse(text);
  let line = 0;
  highlightTree(tree, hl, (from, to, cls) => {
    while (line < lines.length - 1 && starts[line + 1] <= from) line++;
    // A token may span lines (a block comment); split it at line ends.
    let l = line;
    let f = from;
    while (f < to && l < lines.length) {
      const end = Math.min(to, starts[l] + lines[l].length);
      if (end > f) out[l].push([f - starts[l], end - starts[l], cls]);
      l++;
      f = starts[l] ?? to;
    }
  });
  return out;
}

/**
 * Highlights the old side (context and removed lines) and the new side (context and added lines) of a
 * file as two documents, so tokens see their neighbors, then maps the spans back to hunk lines.
 */
export async function highlightFile(file: FileDiff): Promise<FileSpans | null> {
  if (file.binary || !file.hunks.length) return null;
  const path = file.newPath ?? file.oldPath ?? '';
  const language = await languageFor(path);
  if (!language) return null;
  const hl = await getHighlighter();
  const oldLines: string[] = [];
  const newLines: string[] = [];
  const oldAt: [number, number][] = [];
  const newAt: [number, number][] = [];
  let size = 0;
  file.hunks.forEach((h, hi) =>
    h.lines.forEach((ln, li) => {
      size += ln.text.length;
      if (ln.kind !== 'add') {
        oldLines.push(ln.text);
        oldAt.push([hi, li]);
      }
      if (ln.kind !== 'del') {
        newLines.push(ln.text);
        newAt.push([hi, li]);
      }
    }),
  );
  if (size > MAX_CHARS) return null;
  const out: FileSpans = file.hunks.map((h) => h.lines.map(() => []));
  const oldSpans = highlightSide(language, hl, oldLines);
  const newSpans = highlightSide(language, hl, newLines);
  oldAt.forEach(([h, l], i) => {
    if (file.hunks[h].lines[l].kind === 'del') out[h][l] = oldSpans[i];
  });
  newAt.forEach(([h, l], i) => {
    out[h][l] = newSpans[i];
  });
  return out;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]);

/** Inner HTML of a code cell: syntax spans with word-level emphasis marks layered on top. */
export function codeHtml(text: string, spans: readonly Span[] | undefined, emph: readonly [number, number][] | undefined, emphClass: string): string {
  if (!text) return '';
  if (!spans?.length && !emph?.length) return escape(text);
  // Cut points where either a syntax span or an emphasis range starts or ends.
  const cuts = new Set<number>([0, text.length]);
  for (const s of spans ?? []) {
    cuts.add(s[0]);
    cuts.add(s[1]);
  }
  for (const e of emph ?? []) {
    cuts.add(e[0]);
    cuts.add(e[1]);
  }
  const points = [...cuts].filter((p) => p >= 0 && p <= text.length).sort((a, b) => a - b);
  let html = '';
  let si = 0;
  let ei = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    if (to <= from) continue;
    while (spans && si < spans.length && spans[si][1] <= from) si++;
    while (emph && ei < emph.length && emph[ei][1] <= from) ei++;
    const syn = spans && si < spans.length && spans[si][0] <= from ? spans[si][2] : '';
    const em = !!(emph && ei < emph.length && emph[ei][0] <= from);
    const cls = em ? (syn ? `${syn} ${emphClass}` : emphClass) : syn;
    const piece = escape(text.slice(from, to));
    html += cls ? `<span class="${cls}">${piece}</span>` : piece;
  }
  return html;
}
