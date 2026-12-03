import { parseMixed } from '@lezer/common';
import { Tag, tags as t } from '@lezer/highlight';
import type { BlockContext, Element, InlineContext, Line, MarkdownConfig, MarkdownExtension } from '@lezer/markdown';
import { yamlLanguage } from '@codemirror/lang-yaml';
import { isValidTagBody } from './patterns';

/** Highlight tags for the Obsidian-flavored syntax, mapped to classes in cm/highlight.ts. */
export const mdTags = {
  wikilink: Tag.define(t.link),
  embed: Tag.define(t.link),
  tag: Tag.define(),
  highlight: Tag.define(),
  comment: Tag.define(t.comment),
  math: Tag.define(),
  footnote: Tag.define(),
  blockId: Tag.define(),
  frontmatter: Tag.define(t.meta),
};

const SPACE = /\s|^$/;
const PUNCT = /[!-/:-@[-`{-~\p{P}\p{S}]/u;

function isSpaceCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === -1;
}

/** `[[...]]` and `![[...]]`. Children: WikiLinkMark, WikiLinkTarget, WikiLinkPipe, WikiLinkAlias. */
function parseWikiLike(cx: InlineContext, start: number, open: number, node: string): number {
  const end = cx.end;
  let close = -1;
  for (let p = start + open; p < end - 1; p++) {
    const c = cx.char(p);
    if (c === 10) return -1;
    if (c === 93 && cx.char(p + 1) === 93) {
      close = p;
      break;
    }
    if (c === 91 && cx.char(p + 1) === 91) return -1;
  }
  if (close < 0 || close === start + open) return -1;
  const children: Element[] = [cx.elt('WikiLinkMark', start, start + open)];
  // A pipe preceded by a backslash still separates the alias, as used inside tables.
  let pipe = -1;
  for (let p = start + open; p < close; p++) {
    if (cx.char(p) === 124) {
      pipe = p;
      break;
    }
  }
  if (pipe < 0) {
    children.push(cx.elt('WikiLinkTarget', start + open, close));
  } else {
    const targetEnd = cx.char(pipe - 1) === 92 ? pipe - 1 : pipe;
    if (targetEnd > start + open) children.push(cx.elt('WikiLinkTarget', start + open, targetEnd));
    children.push(cx.elt('WikiLinkPipe', targetEnd, pipe + 1));
    if (close > pipe + 1) children.push(cx.elt('WikiLinkAlias', pipe + 1, close));
  }
  children.push(cx.elt('WikiLinkMark', close, close + 2));
  return cx.addElement(cx.elt(node, start, close + 2, children));
}

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };

const inlineParsers: MarkdownConfig['parseInline'] = [
  {
    name: 'Embed',
    before: 'Image',
    parse(cx, next, pos) {
      if (next !== 33 || cx.char(pos + 1) !== 91 || cx.char(pos + 2) !== 91) return -1;
      return parseWikiLike(cx, pos, 3, 'Embed');
    },
  },
  {
    name: 'WikiLink',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 91) return -1;
      return parseWikiLike(cx, pos, 2, 'WikiLink');
    },
  },
  {
    name: 'FootnoteRef',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 94) return -1;
      let p = pos + 2;
      for (; p < cx.end; p++) {
        const c = cx.char(p);
        if (c === 93) break;
        if (isSpaceCode(c) || c === 91) return -1;
      }
      if (p >= cx.end || p === pos + 2) return -1;
      return cx.addElement(cx.elt('FootnoteRef', pos, p + 1, [cx.elt('FootnoteMark', pos, pos + 2), cx.elt('FootnoteLabel', pos + 2, p), cx.elt('FootnoteMark', p, p + 1)]));
    },
  },
  {
    name: 'InlineFootnote',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== 94 || cx.char(pos + 1) !== 91) return -1;
      let depth = 0;
      for (let p = pos + 1; p < cx.end; p++) {
        const c = cx.char(p);
        if (c === 91) depth++;
        else if (c === 93 && --depth === 0) {
          return cx.addElement(cx.elt('InlineFootnote', pos, p + 1, [cx.elt('FootnoteMark', pos, pos + 2), cx.elt('FootnoteMark', p, p + 1)]));
        }
      }
      return -1;
    },
  },
  {
    name: 'Tag',
    parse(cx, next, pos) {
      if (next !== 35) return -1;
      if (pos > cx.offset) {
        const before = cx.slice(pos - 1, pos);
        if (!SPACE.test(before) && !/[([{,;:!?"'*_~=>]/.test(before)) return -1;
      }
      const rest = cx.slice(pos + 1, Math.min(cx.end, pos + 200));
      const m = /^[\p{L}\p{N}_\-/\p{Extended_Pictographic}‍️]+/u.exec(rest);
      if (!m || !isValidTagBody(m[0])) return -1;
      const end = pos + 1 + m[0].length;
      return cx.addElement(cx.elt('Tag', pos, end, [cx.elt('TagMark', pos, pos + 1)]));
    },
  },
  {
    name: 'Highlight',
    after: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
      const before = cx.slice(pos - 1, pos);
      const after = cx.slice(pos + 2, pos + 3);
      const sBefore = SPACE.test(before);
      const sAfter = SPACE.test(after);
      const pBefore = PUNCT.test(before);
      const pAfter = PUNCT.test(after);
      return cx.addDelimiter(HighlightDelim, pos, pos + 2, !sAfter && (!pAfter || sBefore || pBefore), !sBefore && (!pBefore || sAfter || pAfter));
    },
  },
  {
    name: 'Comment',
    before: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 37 || cx.char(pos + 1) !== 37) return -1;
      const text = cx.slice(pos + 2, cx.end);
      const close = text.indexOf('%%');
      if (close < 0) {
        // An unclosed comment hides the rest of the inline section, like reading view.
        return cx.addElement(cx.elt('Comment', pos, cx.end, [cx.elt('CommentMark', pos, pos + 2)]));
      }
      const end = pos + 2 + close + 2;
      return cx.addElement(cx.elt('Comment', pos, end, [cx.elt('CommentMark', pos, pos + 2), cx.elt('CommentMark', end - 2, end)]));
    },
  },
  {
    name: 'InlineMath',
    before: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 36) return -1;
      const display = cx.char(pos + 1) === 36;
      const open = display ? 2 : 1;
      const first = cx.char(pos + open);
      if (first === -1 || (!display && (isSpaceCode(first) || first === 36))) return -1;
      for (let p = pos + open; p < cx.end; p++) {
        const c = cx.char(p);
        if (c === 92) {
          p++;
          continue;
        }
        if (c !== 36) continue;
        if (display) {
          if (cx.char(p + 1) !== 36) continue;
          if (p === pos + open) return -1;
          return cx.addElement(cx.elt('InlineMath', pos, p + 2, [cx.elt('InlineMathMark', pos, pos + 2), cx.elt('InlineMathMark', p, p + 2)]));
        }
        if (isSpaceCode(cx.char(p - 1))) continue;
        const after = cx.char(p + 1);
        if (after >= 48 && after <= 57) continue;
        return cx.addElement(cx.elt('InlineMath', pos, p + 1, [cx.elt('InlineMathMark', pos, pos + 1), cx.elt('InlineMathMark', p, p + 1)]));
      }
      return -1;
    },
  },
  {
    name: 'BlockId',
    parse(cx, next, pos) {
      if (next !== 94 || (pos > cx.offset && !isSpaceCode(cx.char(pos - 1)))) return -1;
      let p = pos + 1;
      while (p < cx.end) {
        const c = cx.char(p);
        if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45) p++;
        else break;
      }
      if (p === pos + 1) return -1;
      let q = p;
      while (q < cx.end && (cx.char(q) === 32 || cx.char(q) === 9)) q++;
      if (q < cx.end && cx.char(q) !== 10) return -1;
      return cx.addElement(cx.elt('BlockId', pos, p));
    },
  },
];

function lineEndPos(cx: BlockContext, line: Line): number {
  return cx.lineStart + line.text.length;
}

const blockParsers: MarkdownConfig['parseBlock'] = [
  {
    name: 'Frontmatter',
    before: 'HorizontalRule',
    parse(cx, line) {
      if (cx.lineStart !== 0 || cx.depth !== 1 || line.text.trimEnd() !== '---') return false;
      const start = 0;
      const marks: Element[] = [cx.elt('FrontmatterMark', 0, 3)];
      const contentStart = line.text.length + 1;
      let contentEnd = contentStart;
      let end = line.text.length;
      let closed = false;
      while (cx.nextLine()) {
        const text = line.text.trimEnd();
        if (text === '---' || text === '...') {
          contentEnd = cx.lineStart;
          marks.push(cx.elt('FrontmatterMark', cx.lineStart, cx.lineStart + text.length));
          end = lineEndPos(cx, line);
          closed = true;
          cx.nextLine();
          break;
        }
        end = lineEndPos(cx, line);
        contentEnd = end;
      }
      const children = [marks[0]];
      if (contentEnd > contentStart) children.push(cx.elt('FrontmatterContent', contentStart, closed ? contentEnd - 1 : contentEnd));
      if (marks[1]) children.push(marks[1]);
      cx.addElement(cx.elt('Frontmatter', start, end, children));
      return true;
    },
  },
  {
    name: 'BlockMath',
    before: 'FencedCode',
    parse(cx, line) {
      if (cx.depth !== 1 || line.indent >= 4) return false;
      const rest = line.text.slice(line.pos);
      if (!rest.startsWith('$$')) return false;
      const from = cx.lineStart + line.pos;
      const after = rest.slice(2);
      const sameLineClose = after.trimEnd().endsWith('$$') && after.trim().length >= 2;
      if (sameLineClose) {
        const lineEnd = lineEndPos(cx, line);
        const closeAt = cx.lineStart + line.text.trimEnd().length - 2;
        cx.addElement(cx.elt('BlockMath', from, lineEnd, [cx.elt('BlockMathMark', from, from + 2), cx.elt('BlockMathMark', closeAt, closeAt + 2)]));
        cx.nextLine();
        return true;
      }
      const children: Element[] = [cx.elt('BlockMathMark', from, from + 2)];
      let end = lineEndPos(cx, line);
      while (cx.nextLine()) {
        end = lineEndPos(cx, line);
        const trimmed = line.text.trimEnd();
        if (trimmed.endsWith('$$')) {
          const at = cx.lineStart + trimmed.length - 2;
          children.push(cx.elt('BlockMathMark', at, at + 2));
          cx.nextLine();
          break;
        }
      }
      cx.addElement(cx.elt('BlockMath', from, end, children));
      return true;
    },
  },
  {
    name: 'CommentBlock',
    before: 'FencedCode',
    parse(cx, line) {
      if (cx.depth !== 1 || line.indent >= 4) return false;
      const rest = line.text.slice(line.pos);
      if (!rest.startsWith('%%') || rest.indexOf('%%', 2) >= 0) return false;
      const from = cx.lineStart + line.pos;
      const children: Element[] = [cx.elt('CommentMark', from, from + 2)];
      let end = lineEndPos(cx, line);
      while (cx.nextLine()) {
        end = lineEndPos(cx, line);
        const idx = line.text.indexOf('%%');
        if (idx >= 0) {
          children.push(cx.elt('CommentMark', cx.lineStart + idx, cx.lineStart + idx + 2));
          cx.nextLine();
          break;
        }
      }
      cx.addElement(cx.elt('CommentBlock', from, end, children));
      return true;
    },
  },
  {
    name: 'FootnoteDefinition',
    before: 'LinkReference',
    parse(cx, line) {
      if (cx.depth !== 1) return false;
      const m = /^\[\^([^\]\s]+)\]:[ \t]?/.exec(line.text.slice(line.pos));
      if (!m) return false;
      const from = cx.lineStart + line.pos;
      const labelEnd = from + 2 + m[1].length;
      const children: Element[] = [cx.elt('FootnoteMark', from, from + 2), cx.elt('FootnoteLabel', from + 2, labelEnd), cx.elt('FootnoteMark', labelEnd, labelEnd + 2)];
      const textStart = from + m[0].length;
      children.push(...cx.parser.parseInline(line.text.slice(line.pos + m[0].length), textStart));
      let end = lineEndPos(cx, line);
      while (cx.nextLine()) {
        if (!/^(?: {2,}|\t)\S/.test(line.text)) break;
        const ws = /^\s*/.exec(line.text)![0].length;
        children.push(...cx.parser.parseInline(line.text.slice(ws), cx.lineStart + ws));
        end = lineEndPos(cx, line);
      }
      cx.addElement(cx.elt('FootnoteDefinition', from, end, children));
      return true;
    },
  },
];

const nodes: MarkdownConfig['defineNodes'] = [
  { name: 'WikiLink', style: mdTags.wikilink },
  { name: 'Embed', style: mdTags.embed },
  { name: 'WikiLinkMark', style: t.processingInstruction },
  { name: 'WikiLinkTarget' },
  { name: 'WikiLinkPipe', style: t.processingInstruction },
  { name: 'WikiLinkAlias' },
  { name: 'Tag', style: mdTags.tag },
  { name: 'TagMark' },
  { name: 'Highlight', style: { 'Highlight/...': mdTags.highlight } },
  { name: 'HighlightMark', style: t.processingInstruction },
  { name: 'Comment', style: { 'Comment/...': mdTags.comment } },
  { name: 'CommentBlock', block: true, style: { 'CommentBlock/...': mdTags.comment } },
  { name: 'CommentMark', style: mdTags.comment },
  { name: 'InlineMath', style: { 'InlineMath/...': mdTags.math } },
  { name: 'InlineMathMark', style: t.processingInstruction },
  { name: 'BlockMath', block: true, style: { 'BlockMath/...': mdTags.math } },
  { name: 'BlockMathMark', style: t.processingInstruction },
  { name: 'FootnoteRef', style: mdTags.footnote },
  { name: 'InlineFootnote', style: mdTags.footnote },
  { name: 'FootnoteMark', style: t.processingInstruction },
  { name: 'FootnoteLabel', style: mdTags.footnote },
  { name: 'FootnoteDefinition', block: true },
  { name: 'BlockId', style: mdTags.blockId },
  { name: 'Frontmatter', block: true },
  { name: 'FrontmatterMark', style: t.processingInstruction },
  { name: 'FrontmatterContent', style: mdTags.frontmatter },
];

const frontmatterYaml: MarkdownConfig = {
  wrap: parseMixed((node) => (node.type.name === 'FrontmatterContent' ? { parser: yamlLanguage.parser } : null)),
};

/** All Obsidian-flavored extensions to the Lezer Markdown parser, used by every editor mode. */
export const obsidianMarkdown: MarkdownExtension = [{ defineNodes: nodes, parseInline: inlineParsers, parseBlock: blockParsers }, frontmatterYaml];
