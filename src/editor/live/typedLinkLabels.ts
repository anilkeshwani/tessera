import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { linkTypeColor, normalizeLinkType } from '@/core/metadata/linkTypes';
import { parseMarkdown } from '@/core/metadata/parse';

const KEY_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*::(?=[ \t])/gu;
const SKIP_NODE = /Code|Comment|Frontmatter|Math|HTML/;

/**
 * Live preview shows the `key::` of a typed link (`supports:: [[Note]]`) as a muted label tinted
 * with the type's color. The text stays as typed, so it edits like any other text. A key is marked
 * only when the metadata parser types a link on that line with it.
 */
function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      const text = line.text;
      if (!text.includes(':: ')) continue;
      const types = new Set<string>();
      for (const l of parseMarkdown(text).links) if (l.type) types.add(l.type);
      if (!types.size) continue;
      for (const m of text.matchAll(KEY_RE)) {
        const type = normalizeLinkType(m[0].slice(0, -2));
        if (!type || !types.has(type)) continue;
        const start = line.from + m.index;
        if (SKIP_NODE.test(tree.resolveInner(start, 1).name)) continue;
        b.add(start, start + m[0].length, Decoration.mark({ class: 'cm-link-type', attributes: { style: `--lt-color: ${linkTypeColor(type)}` } }));
      }
    }
  }
  return b.finish();
}

const theme = EditorView.baseTheme({
  '.cm-link-type': {
    padding: '0 4px',
    borderRadius: '4px',
    background: 'color-mix(in srgb, var(--lt-color) 12%, transparent)',
    color: 'color-mix(in srgb, var(--lt-color) 50%, var(--text-muted))',
    fontSize: '0.88em',
  },
});

/** Muted labels for the keys of typed links in live preview. */
export const typedLinkLabels = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  theme,
];
