import type { App } from '@/core/app';
import { stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import type { HeadingRef } from '@/core/metadata/types';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { headingLabel } from '@/features/panes/outline/headingText';
import { outlineNodes, type OutlineNode } from '@/features/panes/outline/section';
import { SuggestRow } from '../suggestRows';
import type { PaletteProvider } from './types';

interface HeadingItem {
  node: OutlineNode;
  label: string;
  ranges?: [number, number][];
}

/** Headings of the active note, read from the live editor when it has one and from the index otherwise. */
export function createHeadingsProvider(app: App): PaletteProvider<HeadingItem> {
  const path = app.workspace.activeFile();
  const editor = () => {
    const ed = app.workspace.activeEditor();
    return ed && ed.path === path ? ed : null;
  };
  const ed = editor();
  const headings: HeadingRef[] = !path ? [] : ed ? parseMarkdown(ed.getValue()).headings : (app.metadata.getCache(path)?.headings ?? []);
  const all: HeadingItem[] = outlineNodes(headings).map((node) => ({ node, label: headingLabel(node.heading) }));

  const jump = (node: OutlineNode) => {
    if (!path) return;
    const live = editor();
    if (live) {
      const pos = { line: node.line, ch: 0 };
      live.setCursor(pos);
      live.scrollIntoView(pos, true);
      if (!app.workspace.isMobile()) live.focus();
      return;
    }
    const subpath = `#${stripHeadingForLink(node.heading)}`;
    const leaf = app.workspace.activeLeaf();
    const vs = leaf?.viewState();
    if (leaf && vs?.file === path) leaf.setViewState({ ...vs, state: { ...vs.state, subpath } }, { replace: true });
    else void app.workspace.openFile(path, { state: { subpath } });
  };

  return {
    query(q0) {
      const q = q0.trim();
      const items = q
        ? all.flatMap((h) => {
            const m = fuzzy(q, h.label);
            return m ? [{ ...h, ranges: m.ranges }] : [];
          })
        : all;
      return { sections: [{ id: 'headings', items }], matches: items.length, total: all.length };
    },
    render: (it) => (
      <SuggestRow icon="heading" title={it.label || '(empty heading)'} ranges={it.ranges} aside={<span class="sg-badge">{`H${it.node.level}`}</span>} />
    ),
    // The palette closes and returns focus to the editor before this runs, so the cursor move sticks.
    choose: (it) => setTimeout(() => jump(it.node), 0),
    emptyText: !path ? 'Open a note to jump to its headings' : all.length ? 'No matching headings' : 'No headings in this note',
    noun: 'headings',
    hints: [{ key: '↵', label: 'jump' }],
  };
}
