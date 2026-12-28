import { batch, createEffect, createMemo, createSignal, ErrorBoundary, For, on, onCleanup, onMount, Show, type Accessor } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { SettingsTab } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { applySearch, clearSearchHighlights } from './settingsSearch';

/** Nav groups in display order. A tab lands in the group its id or section names. */
const GROUPS = [
  { id: 'main', label: '' },
  { id: 'features', label: 'Features' },
  { id: 'plugins', label: 'Plugins and sync' },
] as const;
type GroupId = (typeof GROUPS)[number]['id'];

const MAIN_ORDER = ['general', 'editor', 'files', 'appearance', 'snippets', 'hotkeys', 'obsidian-import'];
/** Tabs whose content lives inside another tab. Opening one by id shows its host and scrolls to the anchor. */
const ALIASES: Record<string, { tab: string; anchor: string }> = { themes: { tab: 'appearance', anchor: 'themes' }, about: { tab: 'general', anchor: 'about' } };

/**
 * One-line description of each built-in tab, shown under the tab's heading when the theme turns the
 * deck on (`--settings-deck-display`). Tabs from plugins have none and show no deck.
 */
export const TAB_DECKS: Record<string, string> = {
  general: 'Window, zoom and how Tessera starts.',
  editor: 'How notes open and how typing behaves.',
  files: 'Where new notes go, how links are written and what the explorer shows.',
  appearance: 'How the page is set: theme, color, type and layout.',
  snippets: 'Your own CSS, applied on top of the theme.',
  hotkeys: 'Keymap presets and shortcut rules.',
  'obsidian-import': 'Bring settings and themes over from an Obsidian vault.',
  features: 'Turn optional parts of Tessera on or off.',
  'daily-notes': 'A note for each day, created from a template.',
  templates: 'Reusable note skeletons.',
  'note-composer': 'Merge notes and split a note in two.',
  'file-recovery': 'Snapshots of your notes, kept so you can restore an earlier version.',
  'unique-note': 'Notes named with a timestamp, for Zettelkasten-style ids.',
  plugins: 'Plugins installed in this vault.',
  sync: 'Keeps this vault in step across devices through a private Git repository.',
};

function groupOf(t: SettingsTab): GroupId {
  if (t.id === 'features') return 'features';
  if (t.id === 'plugins' || t.id === 'sync' || t.id.startsWith('plugin-')) return 'plugins';
  return t.section === 'features' ? 'features' : 'main';
}

function rank(t: SettingsTab): number {
  const g = groupOf(t);
  if (g === 'main') {
    const i = MAIN_ORDER.indexOf(t.id);
    return i < 0 ? MAIN_ORDER.length + (t.order ?? 100) : i;
  }
  if (g === 'plugins') return t.id === 'plugins' ? -2 : t.id === 'sync' ? -1 : t.order ?? 100;
  return t.id === 'features' ? -1 : t.order ?? 100;
}

/**
 * The settings dialog: a fixed left nav with a search box, and one scrolling pane. Searching mounts every
 * tab once, hides the rows that do not match and groups what is left under its tab.
 */
export function SettingsWindow(props: { tabs: Accessor<SettingsTab[]>; initial?: string; close: () => void; mobile: boolean }) {
  const visibleTabs = createMemo(() => props.tabs().filter((t) => !ALIASES[t.id]));
  const sorted = createMemo(() => [...visibleTabs()].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title)));
  const groups = createMemo(() => GROUPS.map((g) => ({ ...g, tabs: sorted().filter((t) => groupOf(t) === g.id) })).filter((g) => g.tabs.length));

  const start = props.initial ? ALIASES[props.initial] ?? { tab: props.initial, anchor: '' } : undefined;
  const [current, setCurrent] = createSignal<string | null>(start?.tab ?? (props.mobile ? null : groups()[0]?.tabs[0]?.id ?? null));
  const [anchor, setAnchor] = createSignal(start?.anchor ?? '');
  const tab = () => sorted().find((t) => t.id === current()) ?? null;

  const [query, setQuery] = createSignal('');
  const [applied, setApplied] = createSignal('');
  const searching = () => applied().trim().length > 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onInput = (v: string) => {
    setQuery(v);
    clearTimeout(timer);
    timer = setTimeout(() => setApplied(v), v.trim() ? 90 : 0);
  };
  const clear = () => {
    clearTimeout(timer);
    batch(() => {
      setQuery('');
      setApplied('');
    });
  };
  onCleanup(() => {
    clearTimeout(timer);
    clearSearchHighlights();
  });

  const [noMatch, setNoMatch] = createSignal(false);
  let body!: HTMLDivElement;
  let input!: HTMLInputElement;

  const choose = (id: string) => {
    batch(() => {
      clear();
      setAnchor('');
      setCurrent(id);
    });
    body?.scrollTo({ top: 0 });
  };

  // Search: refilter when the query changes and whenever a lazy tab finishes rendering.
  createEffect(() => {
    const q = applied();
    if (!q.trim()) {
      clearSearchHighlights();
      setNoMatch(false);
      return;
    }
    let frame = 0;
    const run = () => {
      frame = 0;
      if (!body) return;
      const found = applySearch(body, q);
      // A tab that is still loading has no rows yet; wait for it before reporting an empty result.
      setNoMatch(!found && !body.querySelector('.settings-loading, .cz-picker-loading'));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(body, { childList: true, subtree: true, characterData: true });
    onCleanup(() => {
      mo.disconnect();
      if (frame) cancelAnimationFrame(frame);
    });
  });

  // Scroll to an anchored section once its lazy content exists.
  createEffect(
    on([current, anchor], ([, a]) => {
      if (!a) return;
      let tries = 0;
      const seek = () => {
        const el = body?.querySelector<HTMLElement>(`[data-anchor="${a}"]`);
        if (el) {
          // Anchor to the heading above the section when there is one.
          const head = el.previousElementSibling?.classList.contains('setting-heading') ? (el.previousElementSibling as HTMLElement) : el;
          body.scrollTo({ top: Math.max(0, head.offsetTop - body.offsetTop - 8) });
        } else if (tries++ < 40) requestAnimationFrame(seek);
      };
      requestAnimationFrame(seek);
    }),
  );

  onMount(() => {
    if (!props.mobile) queueMicrotask(() => input?.focus({ preventScroll: true }));
  });

  const onSearchKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && query()) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  };

  const NavItem = (p: { t: SettingsTab }) => {
    const count = createMemo(() => {
      const c = p.t.count?.();
      return c && c.n > 0 ? c : undefined;
    });
    return (
      <button
        type="button"
        class="settings-nav-item"
        classList={{ 'is-active': !searching() && current() === p.t.id }}
        aria-current={!searching() && current() === p.t.id ? 'page' : undefined}
        onClick={() => choose(p.t.id)}
        data-tab={p.t.id}
        aria-label={count() ? `${p.t.title}, ${count()!.n} ${count()!.unit}` : undefined}
      >
        <Show when={p.t.icon}>
          <Icon name={p.t.icon!} size={16} class="settings-nav-icon" />
        </Show>
        <span class="settings-nav-title">{p.t.title}</span>
        <Show when={count()}>
          {(c) => <span class="settings-nav-count" aria-hidden="true">{c().n}</span>}
        </Show>
        <Show when={props.mobile}>
          <Icon name="chevron-right" size={16} class="settings-nav-more" />
        </Show>
      </button>
    );
  };

  return (
    <div class="settings" classList={{ 'has-detail': !!tab() || searching(), 'is-searching': searching() }}>
      <nav class="settings-nav" aria-label="Settings sections">
        <div class="settings-nav-head">
          <span>Settings</span>
          <Show when={props.mobile}>
            <button type="button" class="icon-btn" aria-label="Close settings" onClick={props.close}>
              <Icon name="x" size={18} />
            </button>
          </Show>
        </div>
        <div class="settings-search">
          <Icon name="search" size={14} class="settings-search-icon" />
          <input
            ref={input}
            type="search"
            class="settings-search-input"
            placeholder="Search settings"
            aria-label="Search settings"
            autocomplete="off"
            spellcheck={false}
            value={query()}
            onInput={(e) => onInput(e.currentTarget.value)}
            onKeyDown={onSearchKey}
          />
          <Show when={query()}>
            <button type="button" class="settings-search-clear" aria-label="Clear search" onClick={() => { clear(); input.focus(); }}>
              <Icon name="x" size={12} />
            </button>
          </Show>
        </div>
        <div class="settings-nav-scroll">
          <For each={groups()}>
            {(g) => (
              <>
                <Show when={g.label}>
                  <div class="settings-nav-label">{g.label}</div>
                </Show>
                <div class="settings-nav-group" role="group" aria-label={g.label || 'Settings'}>
                  <For each={g.tabs}>{(t) => <NavItem t={t} />}</For>
                </div>
              </>
            )}
          </For>
        </div>
      </nav>
      <section class="settings-content">
        <header class="settings-content-head">
          <Show when={props.mobile}>
            <button type="button" class="icon-btn" aria-label="Back" onClick={() => (searching() ? clear() : setCurrent(null))}>
              <Icon name="chevron-left" size={20} />
            </button>
          </Show>
          <div class="settings-content-title">
            <h2>{searching() ? 'Search results' : tab()?.title}</h2>
            <Show when={!searching() && tab() && TAB_DECKS[tab()!.id]}>
              {(deck) => <p class="settings-content-deck">{deck()}</p>}
            </Show>
          </div>
          <Show when={!props.mobile}>
            <button type="button" class="icon-btn settings-close" aria-label="Close settings" onClick={props.close}>
              <Icon name="x" size={16} />
            </button>
          </Show>
        </header>
        <div class="settings-content-body" ref={body}>
          <Show
            when={searching()}
            fallback={
              <Show when={tab()} keyed>
                {(t) => (
                  <ErrorBoundary fallback={(err) => <p class="settings-error">This tab failed to load: {String(err)}</p>}>
                    <Dynamic component={t.component} />
                  </ErrorBoundary>
                )}
              </Show>
            }
          >
            <For each={groups().flatMap((g) => g.tabs)}>
              {(t) => (
                <section class="settings-result-group" data-result-tab={t.id}>
                  <h3 class="settings-result-title">
                    <Show when={t.icon}>
                      <Icon name={t.icon!} size={14} />
                    </Show>
                    {t.title}
                  </h3>
                  <ErrorBoundary fallback={() => null}>
                    <Dynamic component={t.component} />
                  </ErrorBoundary>
                </section>
              )}
            </For>
            <Show when={noMatch()}>
              <div class="settings-empty settings-no-match" role="status">
                <Icon name="search" size={20} />
                <p>No settings match “{applied().trim()}”.</p>
                <button type="button" class="btn btn-ghost" onClick={clear}>Clear search</button>
              </div>
            </Show>
          </Show>
        </div>
      </section>
    </div>
  );
}
