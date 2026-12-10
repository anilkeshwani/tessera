import { createEffect, createMemo, createResource, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from 'solid-js';
import type { App } from '@/core/app';
import type { SearchResult, SearchSkipped } from '@/core/search/types';
import { Icon } from '@/ui/Icon';
import { Button, Highlighted, IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import type { UiImpl } from '@/ui/primitives/ui';
import { bookmarkSearch } from '../bookmarks/store';
import { copyToClipboard, createTextCache, debounce, EmptyState, FileLabel, isMod, openFileFor, Skeleton, useMetadataVersion } from '../shared/common';
import { concordanceOf, plainText, snippetOf } from '../shared/snippet';
import { createConcordance } from '@/features/skin/panes/concordance';
import { VarList, type VarListHandle } from '../shared/VarList';
import {
  applyHint, buildRows, cleanSearchError, hintsFor, LINES_SHOWN, resultsToText, SEARCH_SORTS, SORT_LABELS, totalMatches, type OperatorHint,
  type SearchRow,
} from './searchLogic';
import { searchState } from './state';
import type { ReplaceHandle } from '../replace/ReplacePanel';
import { SkippedSearchNotes } from '../replace/SkippedSearchNotes';

const ReplacePanel = lazy(() => import('../replace/ReplacePanel'));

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
  const [previewReady, setPreviewReady] = createSignal(false);
  const [skipped, setSkipped] = createSignal<SearchSkipped[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [searched, setSearched] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set(), { equals: false });
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set(), { equals: false });
  const [pages, setPages] = createSignal(1);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [focused, setFocused] = createSignal(false);
  const [caret, setCaret] = createSignal(0);
  const [hintIndex, setHintIndex] = createSignal(-1);
  const [replaceFocused, setReplaceFocused] = createSignal(false);
  let input!: HTMLInputElement;
  let replaceInput: HTMLInputElement | undefined;
  let replacer: ReplaceHandle | undefined;
  let list: VarListHandle | undefined;
  let root: HTMLDivElement | undefined;
  const concordance = createConcordance();
  const [narrow, setNarrow] = createSignal(false);
  const [compactHeights, setCompactHeights] = createSignal({ file: 0, match: 0 });
  createEffect(() => {
    if (!concordance() || !root) return;
    const style = getComputedStyle(root);
    const breakpoint = parseFloat(style.getPropertyValue('--sr-concordance-breakpoint'));
    setCompactHeights({ file: parseFloat(style.getPropertyValue('--sr-concordance-file-height')), match: parseFloat(style.getPropertyValue('--sr-concordance-match-height')) });
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width <= breakpoint));
    observer.observe(root);
    onCleanup(() => observer.disconnect());
  });
  // The hit column is as wide as the longest hit shown, so the context beside it stays on one line.
  const [hitCh, setHitCh] = createSignal(0);
  createEffect(on(results, () => setHitCh(0), { defer: true }));
  const reportHit = (n: number) => n > hitCh() && setHitCh(n);

  const error = createMemo(() => {
    const e = st.query().trim() ? app.search.validate(st.query()) : null;
    return e ? cleanSearchError(e) : null;
  });
  const rows = createMemo(() => buildRows(results(), collapsed(), st.collapse(), st.sort() === 'relevance' ? LINES_SHOWN : Infinity, expanded()));

  type PopItem = { kind: 'history'; query: string } | { kind: 'hint'; hint: OperatorHint };
  // Operators are offered for an empty box and while a word that starts one is typed, never after a space, so they do not cover results.
  const hintList = createMemo<OperatorHint[]>(() => {
    if (!focused()) return [];
    const q = st.query();
    if (!q) return hintsFor('', 0);
    return /[^\s(]$/.test(q.slice(0, caret())) ? hintsFor(q, caret()) : [];
  });
  const popItems = createMemo<PopItem[]>(() => {
    if (error()) return [];
    const history: PopItem[] = focused() && !st.query() ? st.history().slice(0, 5).map((query) => ({ kind: 'history', query })) : [];
    return [...history, ...hintList().map((hint): PopItem => ({ kind: 'hint', hint }))];
  });

  const rowHeights = createMemo(() => {
    const m = mobile();
    const compact = concordance() && narrow() ? compactHeights() : null;
    return { file: compact?.file ?? (m ? 48 : 30), more: m ? 40 : 24, match: (compact?.match ?? (m ? 44 : 26)) + (st.context() ? (m ? 48 : 44) : 0) };
  });
  const rowHeight = (r: SearchRow): number => rowHeights()[r.kind];

  let seq = 0;
  async function run(): Promise<void> {
    const query = st.query().trim();
    const my = ++seq;
    // A re-run for the same query (after an index change) keeps the skipped list, and its open state, until it reports.
    if (query !== searched()) setSkipped([]);
    let reported = false;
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
      // Replace lists every note the query finds and reads its hits itself, so it asks for all notes and one line each.
      const replacing = st.replaceOpen() && st.preview();
      const res = await app.search.search(query, {
        matchCase: st.matchCase(), matchAccents: st.matchAccents(), sort: st.sort(), limit: replacing ? Number.MAX_SAFE_INTEGER : PAGE * pages(),
        maxMatchesPerFile: replacing ? 1 : undefined, recentFiles: app.workspace.recentFiles(), onResults: show,
        onSkipped: (files) => { if (my === seq) { reported = true; setSkipped(files); } },
      });
      show(res);
      if (my === seq && !reported) setSkipped([]);
      if (my === seq) setPreviewReady(replacing);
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

  createEffect(on([st.query, st.matchCase, st.matchAccents, st.sort, st.preview], () => { setPreviewReady(false); setPages(1); runDebounced(); }, { defer: false }));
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
  createEffect(
    on(
      st.replaceFocusRequested,
      (n) => {
        if (!n) return;
        queueMicrotask(() => {
          const target = st.query().trim() ? replaceInput : input;
          target?.focus();
          target?.select();
        });
      },
      { defer: true },
    ),
  );
  const toggleReplace = () => {
    const open = !st.replaceOpen();
    st.setReplaceOpen(open);
    queueMicrotask(() => (open ? replaceInput : input)?.focus());
  };
  function onReplaceKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && isMod(e)) {
      e.preventDefault();
      replacer?.replaceAll();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      st.requestPreview();
    } else if (e.key === 'ArrowDown') {
      if (replacer?.focusList()) e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      input.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (st.replacement()) st.setReplacement('');
      else input.focus();
    }
  }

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

  function chooseItem(item: PopItem | undefined): void {
    if (!item) return;
    if (item.kind === 'history') {
      st.setQuery(item.query);
      setHintIndex(-1);
      queueMicrotask(() => input.focus());
    } else applyHintAt(item.hint);
  }

  function onInputKey(e: KeyboardEvent): void {
    const items = popItems();
    if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const next = hintIndex() + (e.key === 'ArrowDown' ? 1 : -1);
      // Past the last item the arrows continue into the results.
      if (!(e.key === 'ArrowDown' && next >= items.length && rows().length)) {
        e.preventDefault();
        setHintIndex(Math.max(-1, Math.min(items.length - 1, next)));
        return;
      }
    }
    if (e.key === 'ArrowDown' && st.replaceOpen()) {
      e.preventDefault();
      replaceInput?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const first = rows()[0];
      if (first) {
        setSelected(first.key);
        list?.element.focus();
        list?.scrollToIndex(0);
      }
    } else if ((e.key === 'Tab' || e.key === 'Enter') && items.length && (hintIndex() >= 0 || (e.key === 'Tab' && st.query()))) {
      e.preventDefault();
      chooseItem(items[Math.max(0, hintIndex())]);
    } else if (e.key === 'Enter') {
      runDebounced.cancel();
      void run();
      if (st.query().trim() && !error()) st.remember(st.query());
      // Cmd+Enter opens the best result in a new tab straight from the box.
      const top = results()[0];
      if (isMod(e) && top && searched() === st.query().trim()) openFileFor(app, top.path, e);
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

  const sortMenu = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    (app.ui as UiImpl).menu(
      SEARCH_SORTS.map((s) => ({ label: SORT_LABELS[s], checked: st.sort() === s, onClick: () => st.setSort(s) })),
      { x: r.left, y: r.bottom + 4 },
      'Sort by',
    );
  };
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
    return n > 0 ? `${n.toLocaleString()} ${n === 1 ? 'match' : 'matches'} in ${f}` : f;
  });
  // The bar shares 270 px with the sort and three buttons, so it drops the word "matches"; the title keeps it.
  const shortSummary = createMemo(() => {
    const rs = results();
    if (!searched()) return '';
    const n = totalMatches(rs);
    const f = `${rs.length.toLocaleString()} ${rs.length === 1 ? 'file' : 'files'}`;
    return n > 0 ? `${n.toLocaleString()} in ${f}` : f;
  });
  const hasMore = () => !searching() && results().length >= PAGE * pages();

  onMount(() => {
    if (st.focusRequested() > 0) input.focus();
  });

  return (
    <div
      class="sr"
      ref={root}
      classList={{ 'is-concordance': concordance(), 'is-concordance-narrow': concordance() && narrow() && !(st.replaceOpen() && st.preview()) }}
      style={concordance() ? { '--sr-hit-ch': String(hitCh()) } : undefined}
    >
      <div class="sr-inputwrap">
        <div class="sr-input" classList={{ 'is-error': !!error(), 'is-focused': focused() }}>
          <Icon name="search" size={14} class="sr-input-icon" />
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
          <span class="sr-input-sep" aria-hidden="true" />
          <button
            type="button"
            class="sr-toggle"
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
            class="sr-toggle"
            classList={{ 'is-active': st.matchAccents() }}
            aria-label="Match accents"
            aria-pressed={st.matchAccents()}
            title="Match accents: resume does not find résumé"
            onClick={() => st.setMatchAccents(!st.matchAccents())}
          >
            é
          </button>
          <button
            type="button"
            class="sr-toggle sr-replace-toggle"
            classList={{ 'is-active': st.replaceOpen() }}
            aria-label="Replace"
            aria-pressed={st.replaceOpen()}
            aria-expanded={st.replaceOpen()}
            title="Replace in all notes"
            data-testid="replace-toggle"
            onClick={toggleReplace}
          >
            <Icon name="replace" size={14} />
          </button>
        </div>
        <Show when={popItems().length > 0}>
          <div class="sr-pop" role="listbox" aria-label="Search suggestions">
            <For each={popItems()}>
              {(item, i) => (
                <>
                  <Show when={i() === 0 || popItems()[i() - 1].kind !== item.kind}>
                    <div class="sr-pop-label">{item.kind === 'history' ? 'Recent searches' : 'Operators'}</div>
                  </Show>
                  <button
                    type="button"
                    class="sr-pop-item"
                    classList={{ 'is-selected': i() === hintIndex() }}
                    role="option"
                    aria-selected={i() === hintIndex()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => chooseItem(item)}
                  >
                    {item.kind === 'history' ? (
                      <>
                        <Icon name="history" size={14} />
                        <span class="sr-pop-token">{item.query}</span>
                      </>
                    ) : (
                      <>
                        <span class="sr-pop-token">{item.hint.token}</span>
                        <span class="sr-pop-desc">{item.hint.description}</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </For>
          </div>
        </Show>
      </div>

      <Show when={skipped().length > 0}>
        <SkippedSearchNotes files={skipped()} />
      </Show>
      <Show when={st.replaceOpen()}>
        <div class="sr-replacewrap">
          <div class="sr-input sr-replace" classList={{ 'is-focused': replaceFocused() }}>
            <Icon name="replace" size={14} class="sr-input-icon" />
            <input
              ref={replaceInput}
              type="text"
              class="sr-input-field"
              placeholder="Replace"
              aria-label="Replace with"
              aria-keyshortcuts="Meta+Enter Control+Enter"
              autocapitalize="off"
              autocomplete="off"
              spellcheck={false}
              value={st.replacement()}
              onInput={(e) => st.setReplacement(e.currentTarget.value)}
              onFocus={() => setReplaceFocused(true)}
              onBlur={() => setReplaceFocused(false)}
              onKeyDown={onReplaceKey}
              data-testid="replace-input"
            />
            <span class="sr-input-sep" aria-hidden="true" />
            <button
              type="button"
              class="sr-toggle"
              classList={{ 'is-active': st.preserveCase() }}
              aria-label="Preserve case"
              aria-pressed={st.preserveCase()}
              title="Preserve case: Otter becomes Seal, OTTER becomes SEAL"
              onClick={() => st.setPreserveCase(!st.preserveCase())}
            >
              AB
            </button>
            <button
              type="button"
              class="sr-toggle"
              classList={{ 'is-active': st.skipCode() }}
              aria-label="Skip code"
              aria-pressed={st.skipCode()}
              title="Skip code: leave code blocks and inline code alone"
              onClick={() => st.setSkipCode(!st.skipCode())}
            >
              <Icon name="code" size={14} />
            </button>
            <button
              type="button"
              class="sr-toggle"
              classList={{ 'is-active': st.skipLinks() }}
              aria-label="Skip link targets"
              aria-pressed={st.skipLinks()}
              title="Skip link targets: links keep pointing where they did"
              onClick={() => st.setSkipLinks(!st.skipLinks())}
            >
              <Icon name="link" size={14} />
            </button>
          </div>
          <div class="sr-bar sr-replace-actions">
            <Button disabled={!st.query().trim() || !!error()} onClick={() => st.requestPreview()}>Preview</Button>
            <Button variant="ghost" aria-pressed={st.wholeWord()} onClick={() => st.setWholeWord(!st.wholeWord())}>Match whole word</Button>
          </div>
        </div>
      </Show>

      <Show when={!st.preview()}>
      <div class="sr-bar">
        <div class="sr-summary" aria-live="polite" title={summary()}>
          <span class="sr-summary-text">{error() ? '' : shortSummary()}</span>
          <Show when={searching()}>
            <span class="ps-spinner" aria-label="Searching" />
          </Show>
        </div>
        <button type="button" class="sr-sort" aria-label="Sort order" title={`Sort order: ${SORT_LABELS[st.sort()]}`} onClick={sortMenu}>
          <Icon name="arrow-up-down" size={15} />
        </button>
        <IconButton icon="chevrons-down-up" label="Collapse results" size={15} active={st.collapse()} onClick={() => st.setCollapse(!st.collapse())} />
        <IconButton icon="align-left" label="Show more context" size={15} active={st.context()} onClick={() => st.setContext(!st.context())} />
        <IconButton icon="ellipsis" label="More options" size={15} onClick={moreMenu} />
      </div>
      </Show>

      <Show when={st.replaceOpen()}>
        <Suspense fallback={<Skeleton rows={5} />}>
          <ReplacePanel
            app={app}
            results={results}
            searching={searching}
            searched={searched}
            previewReady={previewReady}
            concordance={concordance}
            onEscape={() => replaceInput?.focus()}
            ref={(h) => (replacer = h)}
          />
        </Suspense>
      </Show>

      <Show
        when={!st.preview() && rows().length > 0}
        fallback={
          <Show
            when={!st.preview()}
          >
          <Show
            when={!error()}
            fallback={
              <div class="sr-error" role="alert">
                <Icon name="triangle-alert" size={20} strokeWidth={1.5} />
                <div class="sr-error-title">This search cannot run</div>
                <div class="sr-error-text">{error()}</div>
              </div>
            }
          >
            <Show
              when={st.query().trim()}
              fallback={
                <EmptyState icon="search" title="Search your vault">
                  Type words to find notes. Add operators such as <code>tag:#work</code>, <code>path:Projects</code> or <code>[status:done]</code> to narrow results.
                </EmptyState>
              }
            >
              <Show
                when={searched() && !searching()}
                fallback={
                  <Show when={searching()}>
                    <Skeleton rows={5} />
                  </Show>
                }
              >
                <EmptyState icon="search" title="No results">
                  Nothing matches <b class="sr-empty-query">{st.query().trim()}</b>. Try fewer words, remove an operator or turn off Match case.
                </EmptyState>
              </Show>
            </Show>
          </Show>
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
          {(row) => <ResultRow app={app} row={row} texts={texts} selected={selected() === row.key} context={st.context()} concordance={concordance()} onHit={reportHit} onSelect={() => setSelected(row.key)} onToggle={toggleFile} onOpen={open} />}
        </VarList>
        <Show when={hasMore()}>
          <div class="sr-foot">
            <span>Showing the first {results().length.toLocaleString()} files</span>
            <button type="button" class="sr-more-files" onClick={() => (setPages((n) => n + 1), void run())}>
              Show {PAGE} more files
            </button>
          </div>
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
  /** One line per hit with the hits aligned in a column, and the line number at the end. */
  concordance: boolean;
  onHit: (chars: number) => void;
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
        <Icon name="chevron-down" size={12} />
        <span>
          {row.hidden.toLocaleString()} more {props.concordance ? 'in this note' : row.hidden === 1 ? 'line' : 'lines'}
        </span>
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
        aria-expanded={row.matchCount ? !row.collapsed : undefined}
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
        <FileLabel app={props.app} path={row.result.path} />
        <Show when={row.matchCount > 0}>
          <span class="ps-count ps-badge">{row.matchCount}</span>
        </Show>
        <button
          type="button"
          class="sr-file-open icon-btn"
          aria-label="Open file"
          title="Open file"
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
  const snip = createMemo(() => (props.concordance ? concordanceOf : snippetOf)(m.text, m.ranges ?? [[m.start, m.end]]));
  createEffect(() => {
    if (props.concordance) props.onHit(snip().hit.length);
  });
  // The words of the left context are listed from the nearest one outward so the column can drop
  // whole words at its far edge.
  // The left context drops whole words when it does not fit; an ellipsis then sits where the first
  // visible word starts, and a word too close to the edge to leave room for it is dropped as well.
  const [cutAt, setCutAt] = createSignal<number | null>(null);
  const watchClip = (el: HTMLElement) => {
    if (props.concordance || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const words = Array.from(el.children).filter((c): c is HTMLElement => c.tagName === 'SPAN' && !c.classList.contains('sr-snip-pre-cut'));
      for (const w of words) w.style.visibility = '';
      const shown = words.filter((w) => w.offsetTop + w.offsetHeight <= el.clientHeight + 1);
      if (shown.length === words.length) return setCutAt(null);
      const room = parseFloat(getComputedStyle(el).fontSize);
      let first = shown.reduce<HTMLElement | undefined>((m, w) => (!m || w.offsetLeft < m.offsetLeft ? w : m), undefined);
      if (first && first.offsetLeft < room) {
        first.style.visibility = 'hidden';
        first = shown.filter((w) => w !== first).reduce<HTMLElement | undefined>((m, w) => (!m || w.offsetLeft < m.offsetLeft ? w : m), undefined);
      }
      setCutAt(first ? first.offsetLeft : el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    createEffect(on(preWords, () => queueMicrotask(measure), { defer: true }));
    onCleanup(() => ro.disconnect());
  };
  const preWords = () => (snip().pre.match(/\S+\s*|\s+/gu) ?? []).reverse();
  const [lines] = createResource(
    () => (props.context ? row.result.path : null),
    (p) => props.texts.lines(p),
  );
  // Blank lines carry no context, so look up to two lines away for text.
  const around = (dir: -1 | 1) => {
    const l = lines();
    if (!l) return '';
    for (let step = 1; step <= 2; step++) {
      const s = plainText(l[m.line + dir * step] ?? '').trim();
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
      onAuxClick={(e) => e.button === 1 && props.onOpen(row, e)}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(e);
      }}
      {...press}
    >
      <Show when={props.context}>
        <div class="sr-ctx-line">{around(-1) || ' '}</div>
      </Show>
      <div class="sr-match-line">
        <Show when={snip().pre || props.concordance}>
          <span class="sr-snip-pre">
            <Show when={preWords().length} fallback={<span aria-hidden="true">{'\u200b'}</span>}>
              <span class="sr-snip-pre-words" role="img" aria-label={snip().pre} ref={watchClip}>
                <For each={preWords()}>{(w) => <span aria-hidden="true">{w}</span>}</For>
                <Show when={cutAt() !== null}>
                  <span class="sr-snip-pre-cut" aria-hidden="true" style={{ right: `calc(100% - ${cutAt()}px)` }}>{'\u2026'}</span>
                </Show>
              </span>
            </Show>
          </span>
        </Show>
        <mark class="sr-snip-hit">{snip().hit}</mark>
        <span class="sr-snip-post">
          <Highlighted text={snip().post} ranges={snip().ranges} />
        </span>
        <Show when={props.concordance}>
          <span class="sr-snip-num" aria-label={`Line ${m.line + 1}`}>{m.line + 1}</span>
        </Show>
      </div>
      <Show when={props.context}>
        <div class="sr-ctx-line">{around(1) || ' '}</div>
      </Show>
    </div>
  );
}
