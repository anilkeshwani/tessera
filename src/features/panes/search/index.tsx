import { createComponent } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { SearchPane } from './SearchPane';
import { searchState } from './state';
import { replaceRuns, undoLastReplace } from '../replace/lastRun';

export { searchState } from './state';

/** Sets the query and brings the pane forward. `focus` puts the caret in the input. */
function showSearch(app: App, query: string | null, focus: boolean): void {
  const st = searchState(app);
  if (query !== null) st.setQuery(query);
  app.workspace.revealPane('search');
  if (focus) st.requestFocus();
}

export const searchFeature: Feature = {
  id: 'search',
  name: 'Search',
  description: 'Search the vault with operators, regular expressions and property filters.',
  setup(app) {
    const offs = [
      app.workspace.registerPane({ id: 'search', title: 'Search', icon: 'search', side: 'left', order: 10, component: () => createComponent(SearchPane, { app }) }),
      app.commands.register({
        id: 'global-search:open',
        name: 'Search: search in all files',
        icon: 'search',
        hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'f' }],
        run() {
          const selection = app.workspace.activeEditor()?.getSelection().replace(/\s+/g, ' ').trim();
          showSearch(app, selection ? selection : null, true);
        },
      }),
      app.commands.register({
        id: 'global-search:replace',
        name: 'Search: replace in all notes',
        icon: 'replace',
        hotkeys: [{ modifiers: ['Mod', 'Alt', 'Shift'], key: 'f' }],
        run() {
          const selection = app.workspace.activeEditor()?.getSelection().replace(/\s+/g, ' ').trim();
          const st = searchState(app);
          // A selection with spaces becomes a phrase, so replace sees one target.
          if (selection) st.setQuery(/\s/.test(selection) && !selection.includes('"') ? `"${selection}"` : selection);
          st.setReplaceOpen(true);
          app.workspace.revealPane('search');
          st.requestReplaceFocus();
        },
      }),
      app.commands.register({
        id: 'global-search:undo-replace',
        name: 'Search: undo last replace',
        icon: 'undo-2',
        check(checking) {
          const runs = replaceRuns(app);
          if (!runs.last()?.journal || runs.busy()) return false;
          if (!checking) void undoLastReplace(app);
          return true;
        },
      }),
    ];
    const onSearch = (e: Event) => {
      const query = (e as CustomEvent<{ query?: string }>).detail?.query;
      if (typeof query === 'string') showSearch(app, query, false);
    };
    window.addEventListener('tessera:search', onSearch);
    return () => {
      window.removeEventListener('tessera:search', onSearch);
      offs.forEach((o) => o());
    };
  },
};
