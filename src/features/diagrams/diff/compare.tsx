import { Suspense } from 'solid-js';
import type { App } from '@/core/app';
import { SuggestRow } from '@/features/core/suggestRows';
import type { ViewDefinition } from '@/ui/api';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { registerDiffNav } from '@/features/git/diff/navigation';
import { lazyComponent } from '@/ui/lazyComponent';

export const COMPARE_VIEW = 'diagram-compare';
const DiagramDiff = lazyComponent(() => import('./DiagramDiff').then((m) => ({ default: m.DiagramDiff })));
const isComparable = (p: string) => /\.(drawio|dio|drawio\.xml)$/i.test(p);
const stem = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.(drawio\.xml|drawio|dio)$/i, '');

/** Asks for a second diagram and opens the diff of `path` (left) against it (right). */
export function compareWithFile(app: App, path: string): void {
  const files = app.vault.files().filter((f) => isComparable(f.path) && f.path !== path);
  if (!files.length) {
    app.ui.notice('There is no other diagram in the vault to compare with.');
    return;
  }
  app.ui.suggest({
    placeholder: `Compare ${stem(path)} with...`,
    items: (q) => {
      const query = q.trim();
      if (!query) return files;
      return files
        .map((f) => ({ f, m: fuzzy(query, f.path) }))
        .filter((x) => x.m)
        .sort((a, b) => b.m!.score - a.m!.score)
        .map((x) => x.f);
    },
    render: (f, q) => <SuggestRow icon="workflow" title={f.path} ranges={q ? fuzzy(q, f.path)?.ranges : undefined} />,
    onChoose: (f) => void app.workspace.openView(COMPARE_VIEW, { state: { old: path, new: f.path }, target: 'tab' }),
    instructions: [{ key: '↵', label: 'compare' }, { key: 'esc', label: 'cancel' }],
    emptyText: 'No matching diagrams',
  });
}

const pathsOf = (state: Record<string, unknown> | undefined) =>
  typeof state?.old === 'string' && typeof state?.new === 'string' ? { old: state.old, new: state.new } : null;

export function compareViewDefinition(app: App): ViewDefinition {
  return {
    type: COMPARE_VIEW,
    icon: 'git-compare',
    title: (s) => {
      const p = pathsOf(s.state);
      return p ? `Compare: ${stem(p.old)} and ${stem(p.new)}` : 'Compare diagrams';
    },
    component: (props) => {
      const p = pathsOf(props.leaf.viewState().state);
      if (!p) return <div class="dgd-empty">Nothing to compare.</div>;
      const read = (path: string) => async () => (app.vault.get(path) ? app.vault.read(path) : null);
      return (
        <Suspense fallback={<div class="lazy-placeholder" />}>
          <DiagramDiff app={app} readOld={read(p.old)} readNew={read(p.new)} oldLabel={p.old} newLabel={p.new} registerNav={(nav) => registerDiffNav(props.leaf, nav)} />
        </Suspense>
      );
    },
  };
}
