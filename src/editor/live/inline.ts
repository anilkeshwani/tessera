import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSet, type EditorState, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { codeLabels, codeLabelsChanged } from '../code/state';
import { codeInfoTag } from '../code/languages';
import type { SyntaxNode } from '@lezer/common';
import { ctxOf, refreshLive, touches, touchesLines } from './context';
import { BulletWidget, CheckboxWidget, CodeHeaderWidget, EmbedWidget, HrWidget, ImageWidget, MathWidget, TextWidget } from './widgets';
import { embedKind, isExternalUrl, parseCalloutHeader, parseWikilinkInner, splitHighlightColor, splitImageAlt, wikilinkDisplay } from '../syntax/patterns';
import { blockWidgetShown } from './blocks';
import { footnoteNumbers } from './footnoteNumbers';
import { editInPlaceEnabled, isEditingEmbedAt } from '../embed/host';
import { displayLinkTitle } from '../displayLink';
import { ChipWidget, expandLink, expandedLink, liveProto } from './proto';

const hidden = Decoration.replace({});

const MARK_CLASS: Record<string, string> = {
  Emphasis: 'lp-em',
  StrongEmphasis: 'lp-strong',
  Strikethrough: 'lp-strike',
  Highlight: 'lp-highlight',
  InlineCode: 'lp-code',
};

/** Inline HTML tags that live preview renders. Attributes are ignored, so nothing here can run code or load anything. */
const HTML_INLINE = new Set(['sub', 'sup', 'u', 'i', 'b', 'em', 'strong', 'mark', 'kbd', 's', 'del', 'ins', 'small', 'code', 'abbr', 'cite', 'q', 'var', 'samp']);
/** Tags that hide in live preview, leaving their text; links among them stay clickable. */
const HTML_COLLAPSE = new Set(['span', 'a', 'font', 'br', 'wbr', 'div', 'p', 'center', 'section', 'article', 'figure', 'figcaption', 'label', 'time', 'button']);
const HTML_TAG_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*)?>$/;

const MARK_CHILD = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'CodeMark']);

function linkHref(raw: string): string {
  let href = raw.trim();
  if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1);
  href = href.replace(/\\([!-\/:-@[-`{-~])/g, '$1');
  if (isExternalUrl(href)) return href;
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}

/** Width in px of `text` in the editor's text font; supplied by the view, absent in tests. */
export type MeasureText = (text: string) => number;

export interface InlineResult {
  decorations: Range<Decoration>[];
  /** Widgets the cursor should jump over in one step. */
  atomic: Range<Decoration>[];
}

/**
 * Live-preview decorations for the given ranges (normally the viewport). Pure function of the
 * state, so tests can check ranges without a DOM.
 */
export function buildInline(state: EditorState, ranges: readonly { from: number; to: number }[], measure?: MeasureText): InlineResult {
  const out: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const seen = new Set<string>();
  const ctx = ctxOf(state);
  const doc = state.doc;
  const tree = syntaxTree(state);
  const inPlace = editInPlaceEnabled(state);
  // Spike prototypes (proto.ts); an empty set leaves shipped behavior unchanged.
  const proto = state.facet(liveProto);
  const keepMarks = proto.has('reserve') || proto.has('dim') || proto.has('narrow');
  const float = proto.has('float');
  const chip = proto.has('chip');
  const expanded = chip ? state.field(expandedLink, false) ?? null : null;
  const hideAtomic = (from: number, to: number) => {
    if (to <= from) return;
    hide(from, to);
    atomic.push(Decoration.replace({}).range(from, to));
  };
  const chipAt = (from: number, to: number, linkFrom: number, title: string, caretAt: number) => {
    add(Decoration.replace({ widget: new ChipWidget(linkFrom, title, caretAt) }).range(from, to), `chip${from}`);
    atomic.push(Decoration.replace({}).range(from, to));
  };

  const add = (r: Range<Decoration>, key?: string) => {
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    out.push(r);
  };
  const hide = (from: number, to: number) => {
    if (to > from) add(hidden.range(from, to), `h${from}:${to}`);
  };
  const lineClass = (lineFrom: number, cls: string, attrs?: Record<string, string>) => {
    add(Decoration.line({ class: cls, attributes: attrs }).range(lineFrom), `l${lineFrom}:${cls}`);
  };
  const eachLine = (from: number, to: number, rFrom: number, rTo: number, fn: (lineFrom: number, n: number, first: boolean, last: boolean) => void) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    const a = Math.max(first, doc.lineAt(Math.max(from, rFrom)).number);
    const b = Math.min(last, doc.lineAt(Math.min(to, rTo)).number);
    for (let n = a; n <= b; n++) fn(doc.line(n).from, n, n === first, n === last);
  };
  /** Hanging indent for a list line: the width of everything before the item text. */
  const hang = (indent: string, marker: string, extraEm = 0): Record<string, string> | undefined => {
    if (!measure || indent.includes('>')) return undefined;
    const px = measure(indent.replace(/\t/g, ' '.repeat(state.tabSize)) + marker);
    return px > 0 ? { style: extraEm ? `--lp-hang:calc(${px.toFixed(1)}px + ${extraEm}em)` : `--lp-hang:${px.toFixed(1)}px` } : undefined;
  };
  const linkAttrs = (href: string, internal: boolean, resolved: boolean) => {
    const cls = internal ? `lp-link internal-link${resolved ? '' : ' is-unresolved'}` : 'lp-link external-link';
    return { class: cls, attributes: { 'data-href': href } };
  };

  for (const { from: rFrom, to: rTo } of ranges) {
    const htmlOpen: { tag: string; from: number; to: number; href?: string }[] = [];
    tree.iterate({
      from: rFrom,
      to: rTo,
      enter: (ref) => {
        const name = ref.name;
        const node = ref.node;
        const { from, to } = ref;
        switch (name) {
          case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6': {
            const level = name.slice(-1);
            const line = doc.lineAt(from);
            lineClass(line.from, `lp-heading lp-h${level}`);
            if (!touchesLines(state, from, to)) {
              for (let c = node.firstChild; c; c = c.nextSibling) {
                if (c.name !== 'HeaderMark') continue;
                if (c.from === line.from + (line.text.length - line.text.trimStart().length)) {
                  const end = doc.sliceString(c.to, c.to + 1) === ' ' ? c.to + 1 : c.to;
                  hide(c.from, end);
                } else {
                  let start = c.from;
                  while (start > from && doc.sliceString(start - 1, start) === ' ') start--;
                  hide(start, c.to);
                }
              }
            } else {
              // The revealed leading marks hang left of the text so the heading does not move.
              const c = node.firstChild;
              const end = c ? (doc.sliceString(c.to, c.to + 1) === ' ' ? c.to + 1 : c.to) : 0;
              if (c && c.name === 'HeaderMark' && c.from === line.from) {
                add(Decoration.mark({ class: 'lp-heading-hang' }).range(c.from, end), `hh${c.from}`);
                // A heading with no text still needs a line box once its marks hang.
                if (end >= line.to) lineClass(line.from, 'lp-heading-empty');
              }
            }
            return;
          }
          case 'SetextHeading1': case 'SetextHeading2': {
            const first = doc.lineAt(from);
            lineClass(first.from, `lp-heading lp-h${name.slice(-1)}`);
            if (!touchesLines(state, from, to)) {
              const mark = node.lastChild;
              if (mark && mark.name === 'HeaderMark') {
                const ml = doc.lineAt(mark.from);
                if (ml.number !== first.number) {
                  hide(ml.from, ml.to);
                  lineClass(ml.from, 'lp-setext-underline');
                }
              }
            }
            return;
          }
          case 'Emphasis': case 'StrongEmphasis': case 'Strikethrough': case 'Highlight': case 'InlineCode': {
            const revealed = touches(state, from, to);
            let innerFrom = from;
            let innerTo = to;
            const first = node.firstChild;
            const last = node.lastChild;
            if (first && MARK_CHILD.has(first.name)) innerFrom = first.to;
            if (last && last !== first && MARK_CHILD.has(last.name)) innerTo = last.from;
            let cls = MARK_CLASS[name];
            if (name === 'Highlight') {
              const { color } = splitHighlightColor(doc.sliceString(innerFrom, Math.min(innerTo, innerFrom + 4)));
              if (color) {
                cls += ` lp-highlight-${color}`;
                if (!revealed) {
                  const emojiLen = [...doc.sliceString(innerFrom, innerFrom + 4)][0].length;
                  hide(innerFrom, innerFrom + emojiLen);
                  innerFrom += emojiLen;
                }
              }
            }
            if (innerTo > innerFrom) add(Decoration.mark({ class: cls }).range(innerFrom, innerTo));
            if (!revealed && keepMarks) {
              if (first && MARK_CHILD.has(first.name)) add(Decoration.mark({ class: 'lp-proto-mark' }).range(first.from, first.to));
              if (last && last !== first && MARK_CHILD.has(last.name)) add(Decoration.mark({ class: 'lp-proto-mark' }).range(last.from, last.to));
            } else if (!revealed) {
              if (innerFrom > from && first && MARK_CHILD.has(first.name)) hide(from, first.to);
              if (last && last !== first && MARK_CHILD.has(last.name)) hide(last.from, to);
            } else {
              const open = keepMarks ? 'lp-formatting lp-proto-mark is-shown' : float ? 'lp-formatting lp-proto-float-open' : 'lp-formatting';
              const close = keepMarks ? 'lp-formatting lp-proto-mark is-shown' : float ? 'lp-formatting lp-proto-float-close' : 'lp-formatting';
              if (first && MARK_CHILD.has(first.name)) add(Decoration.mark({ class: open }).range(first.from, first.to));
              if (last && last !== first && MARK_CHILD.has(last.name)) add(Decoration.mark({ class: close }).range(last.from, last.to));
            }
            return name === 'InlineCode' ? false : undefined;
          }
          case 'Link': {
            const marks: SyntaxNode[] = [];
            let url: SyntaxNode | null = null;
            for (let c = node.firstChild; c; c = c.nextSibling) {
              if (c.name === 'LinkMark') marks.push(c);
              else if (c.name === 'URL') url = c;
            }
            if (marks.length < 2) return;
            const textFrom = marks[0].to;
            const textTo = marks[1].from;
            const href = url ? linkHref(doc.sliceString(url.from, url.to)) : '';
            const internal = !!url && !isExternalUrl(href);
            const resolved = !internal || !!ctx.resolve(href.split('#')[0].replace(/\.md$/i, '') || ctx.path());
            if (textTo > textFrom && href) add(Decoration.mark(linkAttrs(href, internal, resolved)).range(textFrom, textTo));
            if (!touches(state, from, to) && url && !doc.sliceString(from, to).includes('\n')) {
              hide(from, textFrom);
              hide(textTo, to);
            } else if (chip && url && expanded !== from && !doc.sliceString(from, to).includes('\n')) {
              hideAtomic(from, textFrom);
              chipAt(textTo, to, from, href, textTo + 2);
            } else if (url && float) {
              add(Decoration.mark({ class: 'lp-formatting lp-proto-float-open' }).range(from, textFrom));
              add(Decoration.mark({ class: 'lp-link-url lp-proto-float-below' }).range(textTo, to));
            } else if (url) {
              add(Decoration.mark({ class: 'lp-link-url' }).range(textTo, to));
            }
            return;
          }
          case 'Image': {
            const text = doc.sliceString(from, to);
            if (text.includes('\n')) return false;
            const m = /^!\[([^\]]*)\]\(\s*(<[^>]*>|[^\s)]*)/.exec(text);
            if (!m) return false;
            const { alt, size } = splitImageAlt(m[1]);
            const src = m[2].replace(/^<|>$/g, '');
            const imgLine = doc.lineAt(from);
            if (doc.sliceString(imgLine.from, imgLine.to).trim() === text) lineClass(imgLine.from, 'lp-image-line');
            if (!touches(state, from, to)) {
              add(Decoration.replace({ widget: new ImageWidget(src, alt, size, false) }).range(from, to), `i${from}`);
            } else {
              add(Decoration.widget({ widget: new ImageWidget(src, alt, size, true), side: 1 }).range(to), `i${from}`);
            }
            return false;
          }
          case 'WikiLink': {
            const inner = doc.sliceString(from + 2, to - 2);
            const parsed = parseWikilinkInner(inner);
            const label = displayLinkTitle(ctx.app, parsed, ctx.path()) ?? wikilinkDisplay(parsed);
            const resolved = !parsed.path || !!ctx.resolve(parsed.path);
            const attrs = linkAttrs(parsed.linktext || inner, true, resolved);
            const alias = node.getChild('WikiLinkAlias');
            const target = node.getChild('WikiLinkTarget');
            if (touches(state, from, to) && chip && expanded !== from) {
              if (alias && parsed.alias) {
                hideAtomic(from, alias.from);
                add(Decoration.mark(attrs).range(alias.from, alias.to));
                chipAt(alias.to, to, from, parsed.linktext || inner, from + 2);
              } else {
                hideAtomic(from, from + 2);
                if (target) add(Decoration.mark(attrs).range(target.from, target.to));
                chipAt(to - 2, to, from, parsed.linktext || inner, from + 2);
              }
              return false;
            }
            if (touches(state, from, to) && float) {
              if (alias && parsed.alias) {
                add(Decoration.mark({ class: 'lp-link-url lp-proto-float-below is-left' }).range(from, alias.from));
                add(Decoration.mark({ class: 'lp-link-alias' }).range(alias.from, alias.to));
              } else {
                add(Decoration.mark({ class: 'lp-formatting lp-proto-float-open' }).range(from, from + 2));
                if (target) add(Decoration.mark(attrs).range(target.from, target.to));
              }
              add(Decoration.mark({ class: 'lp-formatting lp-proto-float-close' }).range(to - 2, to));
              return false;
            }
            if (touches(state, from, to)) {
              if (target) add(Decoration.mark(attrs).range(target.from, target.to));
              if (alias) add(Decoration.mark({ class: 'lp-link-alias' }).range(alias.from, alias.to));
              add(Decoration.mark({ class: 'lp-formatting' }).range(from, from + 2));
              add(Decoration.mark({ class: 'lp-formatting' }).range(to - 2, to));
              return false;
            }
            if (alias && parsed.alias) {
              hide(from, alias.from);
              add(Decoration.mark(attrs).range(alias.from, alias.to));
              hide(alias.to, to);
            } else if (target && label === doc.sliceString(target.from, target.to).trim()) {
              hide(from, target.from);
              add(Decoration.mark(attrs).range(target.from, target.to));
              hide(target.to, to);
            } else {
              add(Decoration.replace({ widget: new TextWidget(label, attrs.class, attrs.attributes) }).range(from, to), `w${from}`);
            }
            return false;
          }
          case 'Embed': {
            const inner = doc.sliceString(from + 3, to - 2);
            const parsed = parseWikilinkInner(inner);
            const editing = isEditingEmbedAt(state, from);
            const revealed = !editing && touches(state, from, to);
            const widget = new EmbedWidget(parsed.linktext, parsed.alias, ctx.path(), revealed, editing, inPlace);
            const embedLine = doc.lineAt(from);
            if (embedKind(parsed.linktext) === 'image' && doc.sliceString(embedLine.from, embedLine.to).trim() === doc.sliceString(from, to)) lineClass(embedLine.from, 'lp-image-line');
            if (!revealed) add(Decoration.replace({ widget }).range(from, to), `e${from}`);
            else {
              add(Decoration.mark({ class: 'lp-embed-src' }).range(from, to));
              add(Decoration.widget({ widget, side: 1 }).range(to), `e${from}`);
            }
            return false;
          }
          case 'Tag':
            add(Decoration.mark({ class: 'lp-tag tag', attributes: { 'data-tag': doc.sliceString(from, to) } }).range(from, to));
            return false;
          case 'Comment':
            add(Decoration.mark({ class: 'lp-comment' }).range(from, to));
            return false;
          case 'CommentBlock':
            eachLine(from, to, rFrom, rTo, (lf) => lineClass(lf, 'lp-comment-line'));
            return false;
          case 'InlineMath': {
            const text = doc.sliceString(from, to);
            const display = text.startsWith('$$');
            if (!touches(state, from, to) && !text.includes('\n')) {
              const tex = display ? text.slice(2, -2) : text.slice(1, -1);
              add(Decoration.replace({ widget: new MathWidget(tex, display) }).range(from, to), `m${from}`);
            } else {
              add(Decoration.mark({ class: 'lp-math-src' }).range(from, to));
            }
            return false;
          }
          case 'FootnoteRef': {
            const label = node.getChild('FootnoteLabel');
            const num = label ? state.field(footnoteNumbers, false)?.byLabel.get(doc.sliceString(label.from, label.to)) : undefined;
            if (num !== undefined && !touches(state, from, to)) {
              add(Decoration.replace({ widget: new TextWidget(String(num), 'lp-footnote-ref') }).range(from, to), `w${from}`);
              return false;
            }
            if (label) add(Decoration.mark({ class: 'lp-footnote-ref' }).range(label.from, label.to));
            if (label && !touches(state, from, to)) {
              hide(from, label.from);
              hide(label.to, to);
            }
            return false;
          }
          case 'InlineFootnote':
            add(Decoration.mark({ class: 'lp-footnote-inline' }).range(from, to));
            return false;
          case 'FootnoteDefinition':
            eachLine(from, to, rFrom, rTo, (lf, _n, first) => lineClass(lf, first ? 'lp-footnote-def' : 'lp-footnote-def lp-footnote-cont'));
            return;
          case 'BlockId':
            add(Decoration.mark({ class: 'lp-block-id' }).range(from, to));
            return false;
          case 'Escape':
            if (!touches(state, from, to)) hide(from, from + 1);
            return false;
          case 'URL': {
            const parent = node.parent?.name;
            if (parent === 'Link' || parent === 'Image' || parent === 'LinkReference') return false;
            const href = doc.sliceString(from, to);
            add(Decoration.mark(linkAttrs(/^www\./i.test(href) ? `https://${href}` : href, false, true)).range(from, to));
            return false;
          }
          case 'Autolink': {
            const url = node.getChild('URL');
            if (url) add(Decoration.mark(linkAttrs(doc.sliceString(url.from, url.to), false, true)).range(url.from, url.to));
            if (url && !touches(state, from, to)) {
              hide(from, url.from);
              hide(url.to, to);
            }
            return false;
          }
          case 'Blockquote': {
            if (blockWidgetShown(state, node)) return false;
            if (node.parent?.name === 'Blockquote') return;
            const firstLine = doc.lineAt(from);
            const callout = parseCalloutHeader(firstLine.text.replace(/^\s*>\s?/, ''));
            eachLine(from, to, rFrom, rTo, (lf, _n, first, last) => {
              const text = doc.lineAt(lf).text;
              const depth = (/^(\s*>\s?)+/.exec(text)?.[0].match(/>/g) ?? []).length || 1;
              const cls = callout
                ? `lp-callout-raw${first ? ' lp-callout-first' : ''}${last ? ' lp-callout-last' : ''}`
                : `lp-quote${first ? ' lp-quote-first' : ''}${last ? ' lp-quote-last' : ''}`;
              lineClass(lf, cls, callout ? { 'data-callout': callout.type, style: `--lp-quote-depth:${depth}` } : { style: `--lp-quote-depth:${depth}` });
            });
            return;
          }
          case 'QuoteMark': {
            const line = doc.lineAt(from);
            if (!touches(state, line.from, line.to)) {
              const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
              hide(from, end);
            } else add(Decoration.mark({ class: 'lp-formatting lp-quote-mark' }).range(from, to));
            return false;
          }
          case 'ListMark': {
            const item = node.parent;
            const list = item?.parent;
            if (!item || !list) return false;
            const task = item.getChild('Task');
            const line = doc.lineAt(from);
            const indent = doc.sliceString(line.from, from);
            if (task) {
              const marker = task.getChild('TaskMarker');
              if (marker) {
                const status = doc.sliceString(marker.from + 1, marker.to - 1);
                // Keeps a completed task's strike-through off the indentation.
                if (indent) add(Decoration.mark({ class: 'lp-task-indent' }).range(line.from, from));
                const shown = touches(state, from, marker.to);
                const after = doc.sliceString(marker.to, marker.to + 1) === ' ' ? ' ' : '';
                // The checkbox widget is 1.05em wide plus 0.4em of margin.
                const h = shown ? hang(indent, doc.sliceString(from, marker.to) + after) : hang(indent, after, 1.45);
                lineClass(line.from, `lp-list-line lp-task${h ? ' lp-list-hanging' : ''}${status !== ' ' ? ' is-checked' : ''}`, { 'data-task': status, ...h });
                if (!touches(state, from, marker.to)) {
                  hide(from, marker.from);
                  const w = Decoration.replace({ widget: new CheckboxWidget(status) }).range(marker.from, marker.to);
                  add(w, `c${marker.from}`);
                  atomic.push(Decoration.replace({}).range(from, marker.to));
                }
              }
              return false;
            }
            const after = doc.sliceString(to, to + 1) === ' ' ? ' ' : '';
            // The bullet widget is 1ch wide (the width of "0").
            const bulletShown = list.name === 'OrderedList' || touches(state, from, to + 1);
            const h = hang(indent, (bulletShown ? doc.sliceString(from, to) : '0') + after);
            lineClass(line.from, `lp-list-line${h ? ' lp-list-hanging' : ''}`, h);
            if (list.name === 'OrderedList') {
              add(Decoration.mark({ class: 'lp-list-number' }).range(from, to));
              return false;
            }
            if (!touches(state, from, to + 1)) {
              let depth = 0;
              for (let p = list.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++;
              add(Decoration.replace({ widget: new BulletWidget(depth) }).range(from, to), `b${from}`);
              atomic.push(Decoration.replace({}).range(from, to));
            }
            return false;
          }
          case 'HorizontalRule': {
            const line = doc.lineAt(from);
            lineClass(line.from, 'lp-hr-line');
            if (!touches(state, line.from, line.to)) add(Decoration.replace({ widget: new HrWidget() }).range(from, to), `r${from}`);
            return false;
          }
          case 'FencedCode': {
            if (blockWidgetShown(state, node)) return false;
            const revealed = touches(state, from, to);
            const info = node.getChild('CodeInfo');
            const detected = state.field(codeLabels, false)?.get(from);
            const lang = detected ?? (info ? codeInfoTag(doc.sliceString(info.from, info.to)) : '');
            const marks = node.getChildren('CodeMark');
            eachLine(from, to, rFrom, rTo, (lf, _n, first, last) => {
              const closed = marks.length > 1;
              const fence = !revealed && (first || (last && closed));
              lineClass(lf, `lp-code-line${first ? ' lp-code-first' : ''}${last && closed ? ' lp-code-last' : ''}${fence ? ' lp-code-fence' : ''}`);
              if (revealed) return;
              const line = doc.lineAt(lf);
              if (first) {
                hide(line.from, line.to);
                add(Decoration.widget({ widget: new CodeHeaderWidget(lang, !!detected), side: 1 }).range(line.to), `ch${lf}`);
              } else if (last && closed) hide(line.from, line.to);
            });
            return false;
          }
          case 'CodeBlock':
            eachLine(from, to, rFrom, rTo, (lf, _n, first, last) => lineClass(lf, `lp-code-line lp-code-indented${first ? ' lp-code-first' : ''}${last ? ' lp-code-last' : ''}`));
            return false;
          case 'Table':
            if (blockWidgetShown(state, node)) return false;
            eachLine(from, to, rFrom, rTo, (lf) => lineClass(lf, 'lp-table-raw'));
            return false;
          case 'BlockMath':
            if (blockWidgetShown(state, node)) return false;
            eachLine(from, to, rFrom, rTo, (lf) => lineClass(lf, 'lp-math-src-line'));
            return false;
          case 'Frontmatter':
            if (blockWidgetShown(state, node)) return false;
            eachLine(from, to, rFrom, rTo, (lf) => lineClass(lf, 'lp-frontmatter-line'));
            return false;
          case 'HTMLTag': {
            const raw = doc.sliceString(from, to);
            const m = HTML_TAG_RE.exec(raw);
            const tag = m?.[2].toLowerCase();
            if (!m || !tag) return false;
            if (!HTML_INLINE.has(tag)) {
              // Other tags (span, a, font, br) collapse to their text while the cursor is elsewhere.
              if (HTML_COLLAPSE.has(tag) && !touches(state, from, to)) hide(from, to);
              else if (HTML_COLLAPSE.has(tag)) add(Decoration.mark({ class: 'lp-formatting' }).range(from, to));
              if (tag === 'a') {
                if (!m[1]) {
                  const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(raw);
                  htmlOpen.push({ tag: 'a', from, to, href: href ? (href[1] ?? href[2] ?? href[3]) : undefined });
                } else {
                  let i = htmlOpen.length - 1;
                  while (i >= 0 && htmlOpen[i].tag !== 'a') i--;
                  const open = i >= 0 ? htmlOpen[i] : null;
                  if (open) htmlOpen.length = i;
                  if (open?.href && from > open.to && isExternalUrl(open.href)) add(Decoration.mark(linkAttrs(open.href, false, true)).range(open.to, from));
                }
              }
              return false;
            }
            // Tags pair only inside one paragraph.
            const top = htmlOpen[htmlOpen.length - 1];
            if (top && /\n[ \t]*\n/.test(doc.sliceString(top.to, from))) htmlOpen.length = 0;
            if (!m[1]) {
              htmlOpen.push({ tag, from, to });
              return false;
            }
            let i = htmlOpen.length - 1;
            while (i >= 0 && htmlOpen[i].tag !== tag) i--;
            if (i < 0) return false;
            const open = htmlOpen[i];
            htmlOpen.length = i;
            if (from > open.to) add(Decoration.mark({ tagName: tag, class: 'lp-html-inline' }).range(open.to, from));
            if (touches(state, open.from, to)) {
              add(Decoration.mark({ class: 'lp-formatting' }).range(open.from, open.to));
              add(Decoration.mark({ class: 'lp-formatting' }).range(from, to));
            } else {
              hide(open.from, open.to);
              hide(from, to);
            }
            return false;
          }
          case 'HTMLBlock':
          case 'LinkReference':
            return false;
          default:
            return;
        }
      },
    });
  }
  return { decorations: out, atomic };
}

/** Measures text in the editor's font with a shared canvas; widths are cached per font. */
export function textMeasurer(view: EditorView): MeasureText | undefined {
  if (typeof document === 'undefined') return undefined;
  const ctx = (measureCanvas ??= document.createElement('canvas')).getContext('2d');
  if (!ctx) return undefined;
  const cs = getComputedStyle(view.contentDOM);
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  if (font !== measureFont) {
    measureFont = font;
    measureCache.clear();
  }
  return (text) => {
    let w = measureCache.get(text);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      measureCache.set(text, w);
    }
    return w;
  };
}

let measureCanvas: HTMLCanvasElement | null = null;
let measureFont = '';
const measureCache = new Map<string, number>();

class InlinePlugin {
  decorations: DecorationSet;
  atomic: DecorationSet;

  constructor(view: EditorView) {
    const r = buildInline(view.state, view.visibleRanges, textMeasurer(view));
    this.decorations = Decoration.set(r.decorations, true);
    this.atomic = Decoration.set(r.atomic, true);
  }

  update(u: ViewUpdate): void {
    const treeChanged = syntaxTree(u.startState) !== syntaxTree(u.state);
    const refreshed = u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLive) || e.is(codeLabelsChanged) || e.is(expandLink)));
    if (u.docChanged || u.viewportChanged || u.selectionSet || treeChanged || refreshed) {
      const r = buildInline(u.state, u.view.visibleRanges, textMeasurer(u.view));
      this.decorations = Decoration.set(r.decorations, true);
      this.atomic = Decoration.set(r.atomic, true);
    }
  }
}

export const inlinePreview = ViewPlugin.fromClass(InlinePlugin, {
  decorations: (p) => p.decorations,
  provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic ?? RangeSet.empty),
});
