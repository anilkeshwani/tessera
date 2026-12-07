import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSet, type EditorState, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { ctxOf, refreshLive } from '../live/context';
import { textMeasurer, type MeasureText, type InlineResult } from '../live/inline';
import { BulletWidget, CheckboxWidget, CodeHeaderWidget, EmbedWidget, HrWidget, ImageWidget, MathWidget, TextWidget } from '../live/widgets';
import { embedKind, isExternalUrl, parseCalloutHeader, parseWikilinkInner, splitHighlightColor, splitImageAlt, wikilinkDisplay } from '../syntax/patterns';
import { blockField, blockWidgetShown } from './previewBlocks';
import { footnoteNumbers } from '../live/footnoteNumbers';
import { editInPlaceEnabled, isEditingEmbedAt } from '../embed/host';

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

/**
 * Visual decorations for the given ranges (normally the viewport). Pure function of the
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

  const add = (r: Range<Decoration>, key?: string) => {
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    out.push(r);
    if (r.to > r.from && !r.value.spec.class && !r.value.spec.tagName && !r.value.spec.attributes) atomic.push(r);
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
        if (node.parent?.name === 'Document' || name === 'ListItem') {
          let replaced = false;
          state.field(blockField, false)?.decos.between(from, to, (a, b) => { if (a <= from && b >= to && a < b) replaced = true; });
          if (replaced) return false;
        }
        switch (name) {
          case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6': {
            const level = name.slice(-1);
            const line = doc.lineAt(from);
            lineClass(line.from, `lp-heading lp-h${level}`);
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
            return;
          }
          case 'SetextHeading1': case 'SetextHeading2': {
            const first = doc.lineAt(from);
            lineClass(first.from, `lp-heading lp-h${name.slice(-1)}`);
            const mark = node.lastChild;
            if (mark && mark.name === 'HeaderMark') {
              const ml = doc.lineAt(mark.from);
              if (ml.number !== first.number) {
                hide(ml.from, ml.to);
                lineClass(ml.from, 'lp-setext-underline');
              }
            }
            return;
          }
          case 'Emphasis': case 'StrongEmphasis': case 'Strikethrough': case 'Highlight': case 'InlineCode': {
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
                const emojiLen = [...doc.sliceString(innerFrom, innerFrom + 4)][0].length;
                hide(innerFrom, innerFrom + emojiLen);
                innerFrom += emojiLen;
              }
            }
            if (innerTo > innerFrom) add(Decoration.mark({ class: cls }).range(innerFrom, innerTo));
            if (innerFrom > from && first && MARK_CHILD.has(first.name)) hide(from, first.to);
            if (last && last !== first && MARK_CHILD.has(last.name)) hide(last.from, to);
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
            if (!url && textTo > textFrom) {
              const label = node.getChild('LinkLabel');
              const reference = label ? doc.sliceString(label.from + 1, label.to - 1) : '';
              add(Decoration.mark({ class: 'lp-link internal-link', attributes: { 'data-link-ref': reference || doc.sliceString(textFrom, textTo) } }).range(textFrom, textTo));
            }
            hide(from, textFrom);
            for (let pos = textTo; pos < to;) {
              const line = doc.lineAt(pos);
              hide(pos, Math.min(line.to, to));
              pos = line.to + 1;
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
            add(Decoration.replace({ widget: new ImageWidget(src, alt, size, false) }).range(from, to), `i${from}`);
            return false;
          }
          case 'WikiLink': {
            const inner = doc.sliceString(from + 2, to - 2);
            const parsed = parseWikilinkInner(inner);
            const resolved = !parsed.path || !!ctx.resolve(parsed.path);
            const attrs = linkAttrs(parsed.linktext || inner, true, resolved);
            const alias = node.getChild('WikiLinkAlias');
            const target = node.getChild('WikiLinkTarget');
            if (alias && parsed.alias) {
              hide(from, alias.from);
              add(Decoration.mark(attrs).range(alias.from, alias.to));
              hide(alias.to, to);
            } else if (target && wikilinkDisplay(parsed) === doc.sliceString(target.from, target.to).trim()) {
              hide(from, target.from);
              add(Decoration.mark(attrs).range(target.from, target.to));
              hide(target.to, to);
            } else {
              add(Decoration.replace({ widget: new TextWidget(wikilinkDisplay(parsed), attrs.class, attrs.attributes) }).range(from, to), `w${from}`);
            }
            return false;
          }
          case 'Embed': {
            const inner = doc.sliceString(from + 3, to - 2);
            const parsed = parseWikilinkInner(inner);
            const editing = isEditingEmbedAt(state, from);
            const widget = new EmbedWidget(parsed.linktext, parsed.alias, ctx.path(), false, editing, inPlace);
            const embedLine = doc.lineAt(from);
            if (embedKind(parsed.linktext) === 'image' && doc.sliceString(embedLine.from, embedLine.to).trim() === doc.sliceString(from, to)) lineClass(embedLine.from, 'lp-image-line');
            add(Decoration.replace({ widget }).range(from, to), `e${from}`);
            return false;
          }
          case 'Tag':
            add(Decoration.mark({ class: 'lp-tag tag', attributes: { 'data-tag': doc.sliceString(from, to) } }).range(from, to));
            hide(from, from + 1);
            return false;
          case 'Comment':
            hide(from, to);
            return false;
          case 'CommentBlock':
            eachLine(from, to, rFrom, rTo, (lf) => lineClass(lf, 'lp-comment-line'));
            return false;
          case 'InlineMath': {
            const text = doc.sliceString(from, to);
            const display = text.startsWith('$$');
            if (!text.includes('\n')) {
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
            if (num !== undefined) {
              add(Decoration.replace({ widget: new TextWidget(String(num), 'lp-footnote-ref') }).range(from, to), `w${from}`);
              return false;
            }
            if (label) add(Decoration.mark({ class: 'lp-footnote-ref' }).range(label.from, label.to));
            if (label) {
              hide(from, label.from);
              hide(label.to, to);
            }
            return false;
          }
          case 'InlineFootnote':
            add(Decoration.mark({ class: 'lp-footnote-inline' }).range(from, to));
            hide(from, from + 2);
            hide(to - 1, to);
            return false;
          case 'FootnoteDefinition':
            eachLine(from, to, rFrom, rTo, (lf, _n, first) => lineClass(lf, first ? 'lp-footnote-def' : 'lp-footnote-def lp-footnote-cont'));
            {
              const prefix = /^\[\^([^\]]+)\]:\s*/.exec(doc.lineAt(from).text);
              if (prefix) add(Decoration.replace({ widget: new TextWidget(prefix[1], 'lp-footnote-ref') }).range(from, from + prefix[0].length));
            }
            return;
          case 'BlockId':
            hide(from, to);
            return false;
          case 'Escape':
            hide(from, from + 1);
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
            if (url) {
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
            const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
            hide(from, end);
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
                const after = doc.sliceString(marker.to, marker.to + 1) === ' ' ? ' ' : '';
                // The checkbox widget is 1.05em wide plus 0.4em of margin.
                const h = hang(indent, after, 1.45);
                lineClass(line.from, `lp-list-line lp-task${status !== ' ' ? ' is-checked' : ''}`, { 'data-task': status, ...h });
                hide(from, marker.from);
                const end = marker.to + after.length;
                const w = Decoration.replace({ widget: new CheckboxWidget(status) }).range(marker.from, marker.to);
                add(w, `c${marker.from}`);
                atomic.push(Decoration.replace({}).range(from, end));
              }
              return false;
            }
            const after = doc.sliceString(to, to + 1) === ' ' ? ' ' : '';
            // The bullet widget is 1ch wide (the width of "0").
            const bulletShown = list.name === 'OrderedList';
            lineClass(line.from, 'lp-list-line', hang(indent, (bulletShown ? doc.sliceString(from, to) : '0') + after));
            if (list.name === 'OrderedList') {
              add(Decoration.replace({ widget: new TextWidget(doc.sliceString(from, to), 'lp-list-number') }).range(from, to));
              atomic.push(Decoration.replace({}).range(from, to + after.length));
              return false;
            }
            let depth = 0;
            for (let p = list.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++;
            add(Decoration.replace({ widget: new BulletWidget(depth) }).range(from, to), `b${from}`);
            atomic.push(Decoration.replace({}).range(from, to + after.length));
            return false;
          }
          case 'HorizontalRule': {
            const line = doc.lineAt(from);
            lineClass(line.from, 'lp-hr-line');
            add(Decoration.replace({ widget: new HrWidget() }).range(from, to), `r${from}`);
            return false;
          }
          case 'FencedCode': {
            if (blockWidgetShown(state, node)) return false;
            const info = node.getChild('CodeInfo');
            const lang = info ? doc.sliceString(info.from, info.to).trim() : '';
            const marks = node.getChildren('CodeMark');
            eachLine(from, to, rFrom, rTo, (lf, _n, first, last) => {
              const closed = marks.length > 1;
              const fence = first || (last && closed);
              lineClass(lf, `lp-code-line${first ? ' lp-code-first' : ''}${last && closed ? ' lp-code-last' : ''}${fence ? ' lp-code-fence' : ''}`);
              const line = doc.lineAt(lf);
              if (first) {
                hide(line.from, line.to);
                add(Decoration.widget({ widget: new CodeHeaderWidget(lang), side: 1 }).range(line.to), `ch${lf}`);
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
            hide(from, to);
            const raw = doc.sliceString(from, to);
            const m = HTML_TAG_RE.exec(raw);
            const tag = m?.[2].toLowerCase();
            if (!m || !tag) return false;
            if (!HTML_INLINE.has(tag)) {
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
            hide(open.from, open.to);
            hide(from, to);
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
    const refreshed = u.transactions.some((tr) => tr.reconfigured || tr.effects.some((e) => e.is(refreshLive)));
    if (u.docChanged || u.viewportChanged || treeChanged || refreshed) {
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
