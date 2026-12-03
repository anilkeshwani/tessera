import { createComponent } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { SearchPane } from './SearchPane';
import { searchState } from './state';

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
