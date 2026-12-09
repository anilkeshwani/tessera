import type { SyntaxNode } from '@lezer/common';
import { splitSentences } from './sentences';

type Range = { from: number; to: number };

export interface TextPart extends Range {
  display: string;
  speech: string;
}

export interface Segment extends TextPart {
  literal?: boolean;
  cue?: boolean;
}

const EMOJI = /(?:\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F\p{Emoji_Modifier}]*)*|\p{Regional_Indicator}{2}|[\u200D\uFE0E\uFE0F])/gu;
const SKIP_INLINE = new Set([
  'HeaderMark', 'QuoteMark', 'ListMark', 'TaskMarker', 'EmphasisMark', 'StrikethroughMark', 'HighlightMark',
  'LinkMark', 'LinkTitle', 'LinkLabel', 'FootnoteMark', 'FootnoteLabel', 'FootnoteRef', 'InlineFootnote',
  'Comment', 'CommentBlock', 'BlockId', 'CodeMark',
]);
const HTML_PART = /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![A-Z][^>]*>|<\/?[a-z][\w:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z\d]+);/gi;
/** Elements whose content a reader never sees: raw text (scripts, styles) and templates. */
const UNSEEN_ELEMENTS = new Set(['script', 'style', 'template']);
const HIDDEN_ATTRIBUTE = /\shidden(?=[\s=/>])/i;
/** Elements with no content or end tag; hiding one hides nothing that follows it. */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** True when a start tag hides its element: the `hidden` attribute or an inline `display: none`. */
function hidesElement(tag: string): boolean {
  // Quoted values are blanked for the attribute test, so title="a hidden gem" hides nothing.
  const names = tag.replace(/"[^"]*"|'[^']*'/g, '""');
  const style = /\sstyle\s*=\s*("[^"]*"|'[^']*')/i.exec(tag)?.[1] ?? '';
  return HIDDEN_ATTRIBUTE.test(names) || /display\s*:\s*none/i.test(style);
}
const NO_HTML_INSIDE = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'Comment', 'CommentBlock', 'InlineMath', 'BlockMath']);

/**
 * Source ranges of HTML elements that render as nothing: script, style and template contents and
 * elements hidden with the `hidden` attribute or an inline `display: none`. An element may span
 * several Markdown blocks, so this scans the whole note.
 */
export function unseenHtmlRanges(source: string, root: SyntaxNode): Range[] {
  const ranges: Range[] = [];
  let open: { name: string; from: number; depth: number; blockEnd: number } | null = null;
  const visit = (node: SyntaxNode, blockEnd: number) => {
    if (NO_HTML_INSIDE.has(node.name)) return;
    if (node.name !== 'HTMLTag' && node.name !== 'HTMLBlock') {
      for (const child of children(node)) visit(child, node === root ? child.to : blockEnd);
      return;
    }
    for (const match of source.slice(node.from, node.to).matchAll(HTML_PART)) {
      const tag = /^<(\/?)([a-z][\w:-]*)/i.exec(match[0]);
      if (!tag) continue;
      const name = tag[2].toLowerCase();
      const closing = tag[1] === '/';
      const start = node.from + match.index;
      if (open) {
        if (name !== open.name || /\/>$/.test(match[0])) continue;
        open.depth += closing ? -1 : 1;
        if (open.depth === 0) {
          ranges.push({ from: open.from, to: start + match[0].length });
          open = null;
        }
      } else if (!closing && !/\/>$/.test(match[0]) && !VOID_ELEMENTS.has(name) && (UNSEEN_ELEMENTS.has(name) || hidesElement(match[0]))) {
        open = { name, from: start, depth: 1, blockEnd };
      }
    }
  };
  visit(root, root.to);
  // An element left open hides the rest of the block it started in, never the rest of the note.
  const last = open as { from: number; blockEnd: number } | null;
  if (last) ranges.push({ from: last.from, to: last.blockEnd });
  return ranges;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg)$/i;

export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function stripEmoji(text: string): string {
  return text.replace(EMOJI, '');
}

export function trimRange(source: string, { from, to }: Range): Range {
  while (from < to && /\s/.test(source[from])) from++;
  while (to > from && /\s/.test(source[to - 1])) to--;
  return { from, to };
}

export function children(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

export function finishSentence(text: string): string {
  return /[.!?\u2026]$/.test(text) ? text : `${text}.`;
}

function appendLiteral(segments: Segment[], source: string, from: number, to: number): void {
  const text = source.slice(from, to);
  let start = 0;

  function plain(end: number): void {
    if (start < end) {
      const value = text.slice(start, end);
      segments.push({ from: from + start, to: from + end, display: value, speech: value, literal: true });
    }
  }

  for (const match of text.matchAll(EMOJI)) {
    const end = match.index;
    plain(end);
    start = end + match[0].length;
    segments.push({ from: from + end, to: from + start, display: match[0], speech: '' });
  }
  plain(text.length);
}

export function literalPart(source: string, { from, to }: Range): TextPart | undefined {
  const segments: Segment[] = [];
  appendLiteral(segments, source, from, to);
  return wholePart(segments);
}

export function readInline(source: string, root: SyntaxNode, readMath: boolean, from = root.from, to = root.to, unseen: Range[] = []): Segment[] {
  const segments: Segment[] = [];
  const hidden = (from: number, to: number) => unseen.some((r) => r.from <= from && to <= r.to);

  function add({ from, to }: Range, display: string, speech: string, cue = false): void {
    segments.push({ from, to, display, speech: hidden(from, to) ? '' : stripEmoji(speech), cue });
  }

  function literal(from: number, to: number): void {
    // Split at the edges of unseen elements, so only their part goes silent.
    for (const r of unseen) {
      if (r.to <= from || r.from >= to) continue;
      if (r.from > from) appendLiteral(segments, source, from, r.from);
      const end = Math.min(to, r.to);
      const start = Math.max(from, r.from);
      if (start < end) segments.push({ from: start, to: end, display: source.slice(start, end), speech: '' });
      from = end;
    }
    if (from < to) appendLiteral(segments, source, from, to);
  }

  function contents(node: SyntaxNode, from: number, to: number): void {
    let pos = from;
    for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
      if (child.to <= from) continue;
      if (child.from > pos) literal(pos, child.from);
      if (child.from >= from && child.to <= to) inline(child);
      else if (!SKIP_INLINE.has(child.name)) literal(Math.max(from, child.from), Math.min(to, child.to));
      pos = Math.max(pos, child.to);
    }
    if (pos < to) literal(pos, to);
  }

  function wiki(node: SyntaxNode): void {
    const target = node.getChild('WikiLinkTarget');
    const alias = node.getChild('WikiLinkAlias');
    if (node.name === 'WikiLink' && alias && source.slice(alias.from, alias.to).trim()) {
      literal(alias.from, alias.to);
      return;
    }
    if (!target) return;
    const raw = source.slice(target.from, target.to);
    const [path, heading = ''] = raw.split(/[#^]/, 2);
    const base = path.slice(path.lastIndexOf('/') + 1);
    const nameRange = path.trim()
      ? trimRange(source, { from: target.from + path.length - base.length, to: target.from + path.length })
      : trimRange(source, { from: target.from + 1, to: target.from + 1 + heading.length });
    const name = source.slice(nameRange.from, nameRange.to);
    if (node.name === 'WikiLink') {
      literal(nameRange.from, nameRange.to);
    } else if (IMAGE_EXTENSION.test(name)) {
      add(node, '', 'Image', true);
    } else if (/\.pdf$/i.test(name)) {
      add({ from: nameRange.from, to: nameRange.to - 4 }, name, `Embedded PDF: ${name.slice(0, -4)}`, true);
    } else if (name) {
      add(nameRange, name, `Embedded note: ${name}`, true);
    } else {
      add(node, '', 'Embedded note', true);
    }
  }

  function url(node: SyntaxNode): void {
    const raw = source.slice(node.from, node.to);
    // An email address is read whole ("support at example dot com"); a web address only by its domain.
    const email = /^(mailto:)?[^\s@/:]+@[^\s@/]+$/i.exec(raw);
    if (email) {
      const from = node.from + (email[1]?.length ?? 0);
      add({ from: node.from, to: from }, source.slice(node.from, from), '');
      literal(from, node.to);
      return;
    }
    const address = /^(?:[a-z][\w+.-]*:\/\/|mailto:)?(?:[^/?#@]+@)?(www\.)?([^/?#:\s]+)/i.exec(raw);
    if (!address) return;
    const to = node.from + address[0].length;
    const from = to - address[2].length;
    add({ from: node.from, to: from }, source.slice(node.from, from), '');
    literal(from, to);
    add({ from: to, to: node.to }, source.slice(to, node.to), '');
  }

  function label(node: SyntaxNode): void {
    const [open, close] = node.getChildren('LinkMark');
    if (!open || !close) return;
    const start = segments.length;
    contents(node, open.to, close.from);
    if (node.name === 'Image') {
      const parts = segments.splice(start);
      const alt = wholePart(parts);
      add(alt ?? node, collapse(parts.map((part) => part.display).join('')), alt ? `Image: ${alt.speech}` : 'Image', true);
    }
  }

  function math(node: SyntaxNode): void {
    const [open, close] = node.getChildren(`${node.name}Mark`);
    if (!open) return;
    const inner = trimRange(source, { from: open.to, to: close?.from ?? node.to });
    if (readMath) {
      add({ from: node.from, to: inner.from }, source.slice(node.from, inner.from), '');
      literal(inner.from, inner.to);
      add({ from: inner.to, to: node.to }, source.slice(inner.to, node.to), '');
    } else {
      add(inner.from < inner.to ? inner : node, source.slice(node.from, node.to), 'equation');
    }
  }

  function html(node: SyntaxNode): void {
    let from = node.from;
    for (const match of source.slice(node.from, node.to).matchAll(HTML_PART)) {
      const start = node.from + match.index;
      const to = start + match[0].length;
      literal(from, start);
      if (match[0][0] === '&') {
        const decoded = decodeEntity(match[0]);
        add({ from: start, to }, decoded, decoded);
      } else if (/^<br\b/i.test(match[0])) {
        add({ from: start, to }, ' ', ' ');
      }
      from = to;
    }
    literal(from, node.to);
  }

  function inline(node: SyntaxNode): void {
    if (SKIP_INLINE.has(node.name)) return;
    switch (node.name) {
      case 'WikiLink':
      case 'Embed': wiki(node); break;
      case 'Link':
      case 'Image': label(node); break;
      case 'Autolink': {
        const address = node.getChild('URL');
        if (address) url(address);
        break;
      }
      case 'URL': url(node); break;
      case 'HTMLTag':
      case 'HTMLBlock': html(node); break;
      case 'InlineMath':
      case 'BlockMath': math(node); break;
      case 'InlineCode': {
        const [open, close] = node.getChildren('CodeMark');
        if (open && close) {
          const code = source.slice(open.to, close.from);
          const trim = /[ \r\n]/.test(code[0] ?? '') && /[ \r\n]/.test(code.at(-1) ?? '') && /\S/.test(code) ? 1 : 0;
          literal(open.to + trim, close.from - trim);
        }
        break;
      }
      case 'Tag': {
        const display = source.slice(node.from, node.to);
        add({ from: node.from + 1, to: node.to }, display, display.slice(1).replace(/[/_-]+/g, ' '));
        break;
      }
      case 'Entity': {
        const decoded = decodeEntity(source.slice(node.from, node.to));
        add(node, decoded, decoded);
        break;
      }
      case 'Escape': literal(node.from + 1, node.to); break;
      case 'HardBreak': add(node, ' ', ' '); break;
      default: contents(node, node.from, node.to);
    }
  }

  if (from === root.from && to === root.to) inline(root);
  else contents(root, from, to);
  return segments;
}

export function wholePart(segments: Segment[]): TextPart | undefined {
  return parts(segments, true)[0];
}

function sentenceRanges(speech: string): Range[] {
  const removed: { after: number; count: number }[] = [];
  let count = 0;
  const spaced = speech.replace(/\s+/g, (run: string, offset: number) => {
    if (run.length > 1) {
      removed.push({ after: offset - count + 1, count: run.length - 1 });
      count += run.length - 1;
    }
    return ' ';
  });
  let i = 0;
  count = 0;

  function restore(offset: number): number {
    while (i < removed.length && removed[i].after <= offset) count += removed[i++].count;
    return offset + count;
  }

  return splitSentences(spaced).map(({ from, to }) => ({ from: restore(from), to: restore(to) }));
}

export function parts(segments: Segment[], whole = false): TextPart[] {
  let pos = 0;
  const spans = segments.map((segment) => {
    const start = pos;
    pos += segment.speech.length;
    return { ...segment, start, end: pos };
  });
  const speech = segments.map((segment) => segment.speech).join('');
  const ranges = whole ? [trimRange(speech, { from: 0, to: speech.length })] : sentenceRanges(speech);
  let i = 0;
  const result: TextPart[] = [];
  for (const [index, range] of ranges.entries()) {
    const sentence = collapse(speech.slice(range.from, range.to));
    const displayFrom = ranges[index - 1]?.to ?? 0;
    const displayTo = index === ranges.length - 1 ? speech.length : range.to;
    const display: string[] = [];
    let from: number | undefined;
    let to: number | undefined;
    while (i < spans.length) {
      const span = spans[i];
      if (span.start === span.end && span.start <= displayTo) {
        display.push(span.display);
        i++;
        continue;
      }
      if (span.start >= displayTo) break;
      const start = Math.max(range.from, span.start) - span.start;
      const end = Math.min(range.to, span.end) - span.start;
      if (start < end) {
        from ??= span.from + (span.literal ? start : 0);
        to = span.literal ? span.from + end : span.to;
      }
      const visibleStart = Math.max(displayFrom, span.start) - span.start;
      const visibleEnd = Math.min(displayTo, span.end) - span.start;
      if (visibleStart < visibleEnd) display.push(span.literal ? span.display.slice(visibleStart, visibleEnd) : span.display);
      if (span.end > displayTo) break;
      i++;
    }
    if (from !== undefined && to !== undefined) result.push({ from, to, display: collapse(display.join('')), speech: sentence });
  }
  return result;
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', lsquo: '\u2018',
  rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', euro: '\u20ac', pound: '\u00a3',
  yen: '\u00a5', cent: '\u00a2', deg: '\u00b0', times: '\u00d7', divide: '\u00f7', middot: '\u00b7', bull: '\u2022', laquo: '\u00ab',
  raquo: '\u00bb', sect: '\u00a7', para: '\u00b6', plusmn: '\u00b1', frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be', shy: '',
};

/** Decodes one HTML entity (named, decimal or hex); unknown names stay as written. */
export function decodeEntity(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (all, body: string) => {
    if (body[0] === '#') {
      const n = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
    }
    return NAMED[body] ?? NAMED[body.toLowerCase()] ?? all;
  });
}
