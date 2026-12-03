import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { SearchSort } from '@/core/search/types';
import { pushHistory } from './searchLogic';

export interface SearchPaneState {
  query: Accessor<string>;
  setQuery(q: string): void;
  matchCase: Accessor<boolean>;
  setMatchCase(v: boolean): void;
  collapse: Accessor<boolean>;
  setCollapse(v: boolean): void;
  context: Accessor<boolean>;
  setContext(v: boolean): void;
  sort: Accessor<SearchSort>;
  setSort(s: SearchSort): void;
  history: Accessor<string[]>;
  remember(query: string): void;
  clearHistory(): void;
  /** Set when a command asked the pane to focus its input; the pane clears it. */
  focusRequested: Accessor<number>;
  requestFocus(): void;
}

interface Saved {
  matchCase: boolean;
  collapse: boolean;
  context: boolean;
  sort: SearchSort;
  history: string[];
}

const DATA_KEY = 'search-pane';
const states = new WeakMap<App, SearchPaneState>();

/** One state object per App, shared by the pane, the commands and the bookmarks feature. */
export function searchState(app: App): SearchPaneState {
  let st = states.get(app);
  if (st) return st;
  const saved = app.settings.data<Partial<Saved>>(DATA_KEY, {});
  const [query, setQuery] = createSignal('');
  const [matchCase, setMatchCase] = createSignal(saved.matchCase ?? false);
  const [collapse, setCollapse] = createSignal(saved.collapse ?? false);
  const [context, setContext] = createSignal(saved.context ?? false);
  const [sort, setSort] = createSignal<SearchSort>(saved.sort ?? 'name-asc');
  const [history, setHistory] = createSignal<string[]>(saved.history ?? []);
  const [focusRequested, setFocusRequested] = createSignal(0);
  const persist = () =>
    app.settings.setData(DATA_KEY, { matchCase: matchCase(), collapse: collapse(), context: context(), sort: sort(), history: history() } satisfies Saved);
  st = {
    query,
    setQuery,
    matchCase,
    setMatchCase: (v) => (setMatchCase(v), persist()),
    collapse,
    setCollapse: (v) => (setCollapse(v), persist()),
    context,
    setContext: (v) => (setContext(v), persist()),
    sort,
    setSort: (s) => (setSort(s), persist()),
    history,
    remember: (q) => {
      setHistory((h) => pushHistory(h, q));
      persist();
    },
    clearHistory: () => {
      setHistory([]);
      persist();
    },
    focusRequested,
    requestFocus: () => setFocusRequested((n) => n + 1),
  };
  states.set(app, st);
  return st;
}
