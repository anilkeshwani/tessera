import type { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import type { App } from '@/core/app';
import { Highlighted } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';

interface HeadingItem {
  text: string;
  level: number;
  line: number;
  ranges?: [number, number][];
}

/** ATX headings of the document, skipping fenced code. Reads the live text, so unsaved headings appear. */
export function documentHeadings(view: EditorView): HeadingItem[] {
  const out: HeadingItem[] = [];
  let fence: string | null = null;
  for (let n = 1; n <= view.state.doc.lines; n++) {
    const text = view.state.doc.line(n).text;
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(text);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(text);
    if (m && m[2]) out.push({ text: m[2], level: m[1].length, line: n });
  }
  return out;
}

/** Go to heading: a picker over the note's headings, like VS Code's Go to Symbol. */
export function openHeadingPicker(app: App, view: EditorView): void {
  const all = documentHeadings(view);
  if (!all.length) return app.ui.notice('This note has no headings');
  const minLevel = Math.min(...all.map((h) => h.level));
  app.ui.suggest<HeadingItem>({
    placeholder: 'Go to heading...',
    items: (q) => {
      const query = q.trim();
      if (!query) return all;
      const out: (HeadingItem & { s: number })[] = [];
      for (const h of all) {
        const m = fuzzy(query, h.text);
        if (m) out.push({ ...h, ranges: m.ranges, s: m.score });
      }
      return out.sort((a, b) => b.s - a.s);
    },
    render: (h) => (
      <div class="sg-row">
        <span class="sg-row-icon" style={{ color: 'var(--text-faint)', 'font-size': '11px' }}>
          H{h.level}
        </span>
        <div class="sg-row-text" style={{ 'padding-left': `${(h.level - minLevel) * 14}px` }}>
          <span class="sg-row-title">
            <Highlighted text={h.text} ranges={h.ranges} />
          </span>
        </div>
      </div>
    ),
    onChoose: (h) => {
      const line = view.state.doc.line(Math.min(h.line, view.state.doc.lines));
      setTimeout(() => {
        view.dispatch({ selection: EditorSelection.cursor(line.from), effects: [], scrollIntoView: true });
        view.focus();
      }, 0);
    },
    emptyText: 'No matching headings',
  });
}
