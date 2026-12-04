import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { SearchResult } from '@/core/search/types';
import { Icon } from '@/ui/Icon';
import { Highlighted, IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { bookmarkSearch } from '../bookmarks/store';
import { copyToClipboard, createTextCache, debounce, EmptyState, FileLabel, isMod, openFileFor, useMetadataVersion } from '../shared/common';
import { VarList, type VarListHandle } from '../shared/VarList';
import {
  applyHint, buildRows, hintsFor, LINES_SHOWN, resultsToText, SEARCH_SORTS, SORT_LABELS, totalMatches, trimAroundHit, trimmedRanges, type OperatorHint,
  type SearchRow,
} from './searchLogic';
import { searchState } from './state';

const DEBOUNCE_MS = 100;
/** Files per page of results; "Show more files" asks the engine for the next page. */
const PAGE = 500;

export function SearchPane(props: { app: App }) {
  const app = props.app;
  const st = searchState(app);
  const texts = createTextCache(app);
  onCleanup(() => texts.dispose());
  const mobile = app.workspace.isMobile;

  const [results, setResults] = createSignal<SearchResult[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [searched, setSearched] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set(), { equals: false });
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set(), { equals: false });
  const [pages, setPages] = createSignal(1);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [focused, setFocused] = createSignal(false);
  const [caret, setCaret] = createSignal(0);
  const [hintIndex, setHintIndex] = createSignal(-1);
  let input!: HTMLInputElement;
  let list: VarListHandle | undefined;

  const error = createMemo(() => (st.query().trim() ? app.search.validate(st.query()) : null));
  const rows = createMemo(() => buildRows(results(), collapsed(), st.collapse(), st.sort() === 'relevance' ? LINES_SHOWN : Infinity, expanded()));
  const hints = createMemo(() => (focused() && st.query() ? hintsFor(st.query(), caret()) : focused() ? hintsFor('', 0) : []));
  const showHistory = () => focused() && !st.query() && st.history().length > 0;

  const rowHeight = (r: SearchRow): number => {
    const m = mobile();
    if (r.kind === 'file') return m ? 44 : 30;
    if (r.kind === 'more') return m ? 40 : 24;
    return st.context() ? (m ? 92 : 74) : m ? 44 : 26;
  };

  let seq = 0;
  async function run(): Promise<void> {
    const query = st.query().trim();
    const my = ++seq;
    if (!query || app.search.validate(query)) {
      setResults([]);
      setSearching(false);
      setSearched('');
      return;
    }
    setSearching(true);
    let first = true;
    const show = (res: SearchResult[]) => {
      // A newer search superseded this one; the engine resolves superseded calls to [].
      if (my !== seq) return;
      if (first) {
        first = false;
        setSelected(null);
        setExpanded(new Set<string>());
      }
      setResults(res);
      setSearched(query);
    };
    try {
      const res = await app.search.search(query, {
        matchCase: st.matchCase(), matchAccents: st.matchAccents(), sort: st.sort(), limit: PAGE * pages(),
        recentFiles: app.workspace.recentFiles(), onResults: show,
      });
      show(res);
    } catch (err) {
      console.error('search failed', err);
    } finally {
      if (my === seq) setSearching(false);
    }
  }
  const runDebounced = debounce(() => void run(), DEBOUNCE_MS);
  onCleanup(() => {
    runDebounced.cancel();
    seq++;
  });

  createEffect(on([st.query, st.matchCase, st.matchAccents, st.sort], () => (setPages(1), runDebounced()), { defer: false }));
  // Results follow index changes while a query is active, without clearing them first.
  const version = useMetadataVersion(app, 800);
  createEffect(on(version, () => st.query().trim() && void run(), { defer: true }));
  createEffect(
    on(st.focusRequested, () => {
      queueMicrotask(() => {
        input?.focus();
        input?.select();
      });
    }),
  );
  // Commit to history when a search settles, not on every keystroke.
  const commit = debounce(() => st.query().trim() && !error() && st.remember(st.query()), 1500);
  createEffect(on(st.query, () => commit(), { defer: true }));
  onCleanup(() => commit.cancel());

  const toggleFile = (path: string) =>
    setCollapsed((s) => {
      s.has(path) ? s.delete(path) : s.add(path);
      return s;
    });

  const expand = (path: string) =>
    setExpanded((s) => {
      s.add(path);
      return s;
    });

  function open(row: SearchRow, e: MouseEvent | KeyboardEvent | null): void {
    if (row.kind === 'more') {
      expand(row.result.path);
      return;
    }
    if (row.kind === 'file') {
      openFileFor(app, row.result.path, e);
      return;
    }
    const m = row.match;
    openFileFor(app, row.result.path, e, { state: { select: { from: m.offset, to: m.offset + (m.end - m.start) } } });
  }

  function onListKey(e: KeyboardEvent): void {
    const rs = rows();
    if (!rs.length) return;
    let idx = rs.findIndex((r) => r.key === selected());
    const go = (i: number) => {
      idx = Math.max(0, Math.min(rs.length - 1, i));
      setSelected(rs[idx].key);
      list?.scrollToIndex(idx);
    };
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(idx < 0 ? 0 : idx + 1); break;
      case 'ArrowUp':
        e.preventDefault();
        if (idx <= 0) input.focus();
        else go(idx - 1);
        break;
      case 'Home': e.preventDefault(); go(0); break;
      case 'End': e.preventDefault(); go(rs.length - 1); break;
      case 'PageDown': e.preventDefault(); go(idx + 8); break;
      case 'PageUp': e.preventDefault(); go(idx - 8); break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        const r = rs[idx];
        if (r?.kind === 'file' && (e.key === 'ArrowLeft') !== r.collapsed) {
          e.preventDefault();
          toggleFile(r.result.path);
        } else if (r?.kind === 'match' && e.key === 'ArrowLeft') {
          e.preventDefault();
          const head = rs.findIndex((x) => x.kind === 'file' && x.result.path === r.result.path);
          if (head >= 0) go(head);
        }
        break;
      }
      case 'Enter':
        if (idx >= 0) {
          e.preventDefault();
          open(rs[idx], e);
        }
        break;
      case 'Escape': input.focus(); break;
    }
  }

  function onInputKey(e: KeyboardEvent): void {
    const hs = hints();
    if (hs.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && st.query()) {
      e.preventDefault();
      setHintIndex((i) => (e.key === 'ArrowDown' ? Math.min(hs.length - 1, i + 1) : Math.max(-1, i - 1)));
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const first = rows()[0];
      if (first) {
        setSelected(first.key);
        list?.element.focus();
        list?.scrollToIndex(0);
      }
    } else if ((e.key === 'Tab' || e.key === 'Enter') && hs.length && (hintIndex() >= 0 || e.key === 'Tab') && st.query()) {
      e.preventDefault();
      applyHintAt(hs[Math.max(0, hintIndex())]);
    } else if (e.key === 'Enter') {
      runDebounced.cancel();
      void run();
      if (st.query().trim() && !error()) st.remember(st.query());
    } else if (e.key === 'Escape') {
      if (st.query()) st.setQuery('');
      else input.blur();
    }
  }

  function applyHintAt(h: OperatorHint | undefined): void {
    if (!h) return;
    const r = applyHint(st.query(), input.selectionStart ?? st.query().length, h);
    st.setQuery(r.query);
    setHintIndex(-1);
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(r.caret, r.caret);
      setCaret(r.caret);
    });
  }

  const sortMenu = (e: MouseEvent) =>
    app.ui.menu(
      SEARCH_SORTS.map((s) => ({ label: SORT_LABELS[s], checked: st.sort() === s, onClick: () => st.setSort(s) })),
      e,
    );
  const moreMenu = (e: MouseEvent) =>
    app.ui.menu(
      [
        { label: 'Copy search results', icon: 'copy', disabled: !results().length, onClick: () => void copyToClipboard(app, resultsToText(results()), 'Search results copied') },
        { label: 'Bookmark search', icon: 'bookmark', disabled: !st.query().trim(), onClick: () => bookmarkSearch(app, st.query()) },
        { type: 'separator' },
        { label: 'Clear search history', icon: 'trash-2', disabled: !st.history().length, onClick: () => st.clearHistory() },
      ],
      e,
    );

  const summary = createMemo(() => {
    const rs = results();
    if (!searched()) return '';
    const n = totalMatches(rs);
    const files = rs.length;
    const f = `${files.toLocaleString()} ${files === 1 ? 'file' : 'files'}`;
    const base = n > 0 ? `${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'} in ${f}` : `${f}`;
    return files >= PAGE * pages() ? `${base} (showing the first ${files.toLocaleString()} files)` : base;
  });

  onMount(() => {
    if (st.focusRequested() > 0) input.focus();
  });

  return (
    <div class="sr">
      <div class="sr-toolbar">
        <button
          type="button"
          class="icon-btn ps-aa"
          classList={{ 'is-active': st.matchCase() }}
          aria-label="Match case"
          aria-pressed={st.matchCase()}
          title="Match case"
          onClick={() => st.setMatchCase(!st.matchCase())}
        >
          Aa
        </button>
        <button
          type="button"
          class="icon-btn ps-aa"
          classList={{ 'is-active': st.matchAccents() }}
          aria-label="Match accents"
          aria-pressed={st.matchAccents()}
          title="Match accents"
          onClick={() => st.setMatchAccents(!st.matchAccents())}
        >
          á
        </button>
        <IconButton icon="chevrons-down-up" label="Collapse results" active={st.collapse()} onClick={() => st.setCollapse(!st.collapse())} />
        <IconButton icon="align-left" label="Show more context" active={st.context()} onClick={() => st.setContext(!st.context())} />
        <span class="ps-toolbar-fill" />
        <IconButton icon="arrow-up-down" label="Sort order" onClick={sortMenu} />
        <IconButton icon="ellipsis" label="More options" onClick={moreMenu} />
      </div>

      <div class="sr-inputwrap">
        <div class="sr-input" classList={{ 'is-error': !!error(), 'is-focused': focused() }}>
          <Icon name="search" size={15} class="sr-input-icon" />
          <input
            ref={input}
            type="text"
            class="sr-input-field"
            placeholder="Search"
            aria-label="Search query"
            aria-invalid={!!error()}
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            value={st.query()}
            onInput={(e) => {
              st.setQuery(e.currentTarget.value);
              setCaret(e.currentTarget.selectionStart ?? 0);
              setHintIndex(-1);
            }}
            onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onFocus={() => setFocused(true)}
            onBlur={() => setTimeout(() => setFocused(false), 120)}
            onKeyDown={onInputKey}
          />
          <Show when={st.query()}>
            <IconButton icon="x" label="Clear search" size={14} class="sr-input-clear" onClick={() => { st.setQuery(''); input.focus(); }} />
          </Show>
        </div>
        <Show when={hints().length > 0 && !error()}>
          <div class="sr-pop" role="listbox" aria-label="Search operators">
            <For each={hints()}>
              {(h, i) => (
                <button
                  type="button"
                  class="sr-pop-item"
                  classList={{ 'is-selected': i() === hintIndex() }}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => applyHintAt(h)}
                >
                  <span class="sr-pop-token">{h.token}</span>
                  <span class="sr-pop-desc">{h.description}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={showHistory()}>
          <div class="sr-pop" role="listbox" aria-label="Recent searches">
            <div class="sr-pop-label">Recent searches</div>
            <For each={st.history()}>
              {(h) => (
                <button type="button" class="sr-pop-item" onPointerDown={(e) => e.preventDefault()} onClick={() => st.setQuery(h)}>
                  <Icon name="history" size={14} />
                  <span class="sr-pop-token">{h}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>

      <Show when={error()}>
        <div class="sr-error" role="alert">{error()}</div>
      </Show>
      <div class="sr-summary" aria-live="polite">
        <span>{error() ? '' : summary() || (searching() ? '' : ' ')}</span>
        <Show when={searching()}>
          <span class="ps-spinner" aria-label="Searching" />
        </Show>
      </div>

      <Show
        when={rows().length > 0}
        fallback={
          <Show
            when={!st.query().trim()}
            fallback={
              <Show when={searched() && !searching() && !error()}>
                <EmptyState icon="search" title="No results">Try fewer words, a different operator or turn off Match case.</EmptyState>
              </Show>
            }
          >
            <EmptyState icon="search" title="Search your vault">
              Type words to find notes. Add operators such as <code>tag:#work</code>, <code>path:Projects</code> or <code>[status:done]</code> to narrow results.
            </EmptyState>
          </Show>
        }
      >
        <VarList
          items={rows()}
          heightOf={rowHeight}
          class="sr-list"
          tabIndex={0}
          aria-label="Search results"
          ref={(h) => (list = h)}
          onKeyDown={onListKey}
        >
          {(row) => <ResultRow app={app} row={row} texts={texts} selected={selected() === row.key} context={st.context()} onSelect={() => setSelected(row.key)} onToggle={toggleFile} onOpen={open} />}
        </VarList>
        <Show when={!searching() && results().length >= PAGE * pages()}>
          <button type="button" class="sr-more-files" onClick={() => (setPages((n) => n + 1), void run())}>
            Show {PAGE} more files
          </button>
        </Show>
      </Show>
    </div>
  );
}

function ResultRow(props: {
  app: App;
  row: SearchRow;
  texts: ReturnType<typeof createTextCache>;
  selected: boolean;
  context: boolean;
  onSelect: () => void;
  onToggle: (path: string) => void;
  onOpen: (row: SearchRow, e: MouseEvent | KeyboardEvent | null) => void;
}) {
  const row = props.row;
  if (row.kind === 'more') {
    return (
      <div
        class="sr-match sr-more"
        classList={{ 'is-selected': props.selected }}
        role="option"
        aria-selected={props.selected}
        onClick={(e) => {
          props.onSelect();
          props.onOpen(row, e);
        }}
      >
        {row.hidden.toLocaleString()} more {row.hidden === 1 ? 'line' : 'lines'}
      </div>
    );
  }
  const menu = (at: MouseEvent | { x: number; y: number }) => {
    props.onSelect();
    props.app.ui.menu(
      [
        { label: 'Open', icon: 'file-text', onClick: () => props.onOpen(row, null) },
        { label: 'Open in new tab', icon: 'external-link', onClick: () => void props.app.workspace.openFile(row.result.path, { target: 'tab' }) },
        { label: 'Open to the right', icon: 'columns-2', onClick: () => void props.app.workspace.openFile(row.result.path, { target: 'split-right' }) },
        { label: 'Copy path', icon: 'clipboard', onClick: () => void copyToClipboard(props.app, row.result.path, 'Path copied') },
      ],
      at,
    );
  };
  const press = longPress(menu);

  if (row.kind === 'file') {
    return (
      <div
        class="sr-file"
        classList={{ 'is-selected': props.selected, 'is-collapsed': row.collapsed }}
        role="option"
        aria-selected={props.selected}
        onClick={(e) => {
          props.onSelect();
          if (isMod(e)) props.onOpen(row, e);
          else if (row.matchCount) props.onToggle(row.result.path);
          else props.onOpen(row, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          menu(e);
        }}
        {...press}
      >
        <Show when={row.matchCount > 0} fallback={<Icon name="file-text" size={14} class="sr-file-icon" />}>
          <Icon name="chevron-right" size={14} class="ps-chevron sr-file-chevron" />
        </Show>
        <FileLabel path={row.result.path} />
        <Show when={row.matchCount > 0}>
          <span class="ps-count">{row.matchCount}</span>
        </Show>
        <button
          type="button"
          class="sr-file-open icon-btn"
          aria-label="Open file"
          onClick={(e) => {
            e.stopPropagation();
            props.onOpen(row, e);
          }}
        >
          <Icon name="external-link" size={14} />
        </button>
      </div>
    );
  }

  const m = row.match;
  const t = trimAroundHit(m.text, m.start, m.end);
  const [lines] = createResource(
    () => (props.context ? row.result.path : null),
    (p) => props.texts.lines(p),
  );
  // Blank lines carry no context, so look up to two lines away for text.
  const around = (dir: -1 | 1) => {
    const l = lines();
    if (!l) return '';
    for (let step = 1; step <= 2; step++) {
      const s = l[m.line + dir * step]?.trim();
      if (s) return s.length > 160 ? `${s.slice(0, 160)}\u2026` : s;
    }
    return '';
  };
  return (
    <div
      class="sr-match"
      classList={{ 'is-selected': props.selected, 'has-context': props.context }}
      role="option"
      aria-selected={props.selected}
      onClick={(e) => {
        props.onSelect();
        props.onOpen(row, e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(e);
      }}
      {...press}
    >
      <Show when={props.context}>
        <div class="sr-ctx-line">{around(-1) || ' '}</div>
      </Show>
      <div class="sr-match-line">
        <Highlighted text={t.text} ranges={trimmedRanges(m, t)} />
      </div>
      <Show when={props.context}>
        <div class="sr-ctx-line">{around(1) || ' '}</div>
      </Show>
    </div>
  );
}
