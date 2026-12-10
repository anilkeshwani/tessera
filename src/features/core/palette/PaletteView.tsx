import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { createCommandsProvider } from './commandsProvider';
import { createHeadingsProvider } from './headingsProvider';
import { createNotesProvider } from './notesProvider';
import { buildRows, revealRow, stepOption, type PaletteRow } from './rows';
import { createSettingsProvider } from './settingsProvider';
import { createTagsProvider } from './tagsProvider';
import { cycleScope, parseScopedInput, scopeAfterBackspace, scopeDef, SCOPES, type ScopeId } from './scopes';
import type { KeyLike, PaletteInit, PaletteProvider } from './types';
import './palette.css';

const rowHeight = () => (window.matchMedia('(max-width: 700px)').matches ? 52 : 40);

const makers: Record<ScopeId, (app: App) => PaletteProvider<never>> = {
  commands: createCommandsProvider as never,
  notes: createNotesProvider as never,
  headings: createHeadingsProvider as never,
  tags: createTagsProvider as never,
  settings: createSettingsProvider as never,
};

export interface PaletteHandle {
  /** Moves the open palette to `scope` and makes it the scope that Backspace returns to. */
  setScope(scope: ScopeId): void;
}

/** The command palette and quick switcher in one dialog: a scope chooser, a sectioned virtual list and a footer. */
export function PaletteView(props: { app: App; scope: ScopeId; init?: PaletteInit; close: () => void; register: (h: PaletteHandle | null) => void }) {
  const [scope, setScope] = createSignal<ScopeId>(props.scope);
  const [base, setBase] = createSignal<ScopeId>(props.scope);
  const [query, setQuery] = createSignal('');
  const [sel, setSel] = createSignal(0);
  let list: VirtualListHandle | undefined;
  let input!: HTMLInputElement;
  let closed = false;

  // A provider is built the first time its scope is shown, so opening the palette costs only the scope it opens in.
  const providers = new Map<ScopeId, PaletteProvider<unknown>>();
  const provider = (id: ScopeId) => {
    let p = providers.get(id);
    if (!p) providers.set(id, (p = makers[id](props.app) as PaletteProvider<unknown>));
    return p;
  };

  const result = createMemo(() => {
    const p = provider(scope());
    const q = query();
    const t = performance.now();
    const r = p.query(q);
    const model = buildRows(r.sections);
    return { p, q, r, model, ms: performance.now() - t };
  });
  const model = () => result().model;
  const count = () => model().optionRows.length;

  createEffect(
    on(result, () => {
      setSel(0);
      list?.scrollToIndex(0, 'start');
    }),
  );

  const choose = (option: number, e: { mod: boolean; alt: boolean; shift: boolean }) => {
    const row = model().rows[model().optionRows[option]];
    if (!row || row.kind !== 'item') return;
    const { p, q } = result();
    closed = true;
    props.close();
    p.choose(row.item, e, q);
  };

  const switchTo = (next: ScopeId) => {
    if (next === scope()) return;
    setScope(next);
    input.focus();
  };

  const move = (step: number, wrap = true) => {
    const n = count();
    if (!n) return;
    setSel((s) => (wrap ? stepOption(s, n, step) : Math.max(0, Math.min(n - 1, s + step))));
    const row = revealRow(model(), sel());
    // The first row sits under the list padding, so go to the very top to keep its head fully in view.
    if (row === 0 && list) list.element.scrollTop = 0;
    else list?.scrollToIndex(row);
  };

  /** Handles one navigation key; returns whether it was one. Keys typed during loading are replayed through here. */
  const handleKey = (e: KeyLike): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) move(1);
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) move(-1);
    else if (e.key === 'PageDown') move(10, false);
    else if (e.key === 'PageUp') move(-10, false);
    else if (e.key === 'Enter') choose(sel(), { mod, alt: e.altKey, shift: e.shiftKey });
    else if (e.key === 'Tab' && !mod && !e.altKey) switchTo(cycleScope(scope(), e.shiftKey ? -1 : 1));
    else if (e.key === 'Backspace' && input.selectionStart === 0 && input.selectionEnd === 0) {
      const back = scopeAfterBackspace(scope(), base(), query());
      if (back === null) return false;
      setScope(back);
    } else return false;
    return true;
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || !handleKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onInput = (e: InputEvent & { currentTarget: HTMLInputElement }) => {
    const raw = e.currentTarget.value;
    const parsed = e.isComposing ? { scope: scope(), query: raw, switched: false } : parseScopedInput(raw, scope());
    if (parsed.switched) {
      setScope(parsed.scope);
      e.currentTarget.value = parsed.query;
    }
    setQuery(parsed.query);
  };

  props.register({
    setScope(next) {
      setBase(next);
      switchTo(next);
    },
  });
  onCleanup(() => {
    closed = true;
    props.register(null);
    providers.forEach((p) => p.dispose?.());
  });

  const def = () => scopeDef(scope());
  const optionId = (n: number) => `sg-${n}`;
  const headOwns = (row: Extract<PaletteRow<unknown>, { kind: 'head' }>) => {
    const ids: string[] = [];
    for (let i = row.firstOption; i <= row.lastOption; i++) ids.push(optionId(i));
    return ids.join(' ');
  };
  const countText = () => {
    const { r, q, p } = result();
    const noun = r.total === 1 ? p.noun.replace(/s$/, '') : p.noun;
    return q.trim() ? `${r.matches} of ${r.total} ${noun}` : `${r.total} ${noun}`;
  };
  const hints = () => [{ key: '↑↓', label: 'navigate' }, ...result().p.hints, { key: '⇥', label: 'scope' }, { key: 'esc', label: 'dismiss' }];

  return (
    <div class="suggest palette" data-scope={scope()} data-os={props.app.commands.os}>
      <div class="suggest-input-row">
        <span class="palette-prompt" aria-hidden="true">{def().prefix}</span>
        <button
          type="button"
          class="palette-chip"
          tabindex="-1"
          aria-label={`Search scope: ${def().label}. Switch scope`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => switchTo(cycleScope(scope()))}
        >
          <Icon name={def().icon} size={14} />
          {def().label}
        </button>
        <input
          ref={(el) => {
            input = el;
            queueMicrotask(() => {
              if (closed) return;
              // The modal frame has no title here, so name the dialog for screen readers.
              el.closest('[role="dialog"]')?.setAttribute('aria-label', 'Command palette and quick switcher');
              el.focus();
              el.select();
              let raw = '';
              let consumed = 0;
              for (const event of props.init?.events ?? []) {
                if (closed || document.activeElement !== el) break;
                if (!('text' in event)) {
                  handleKey(event);
                  continue;
                }
                // Shell snapshots still contain prefixes already consumed by the real input.
                // Apply each edit after those prefixes so subsequent typing keeps its scope.
                const next = event.text;
                let from = 0;
                while (from < raw.length && from < next.length && raw[from] === next[from]) from++;
                let end = raw.length;
                let nextEnd = next.length;
                while (end > from && nextEnd > from && raw[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
                el.value = el.value.slice(0, Math.max(0, from - consumed)) + next.slice(from, nextEnd) + el.value.slice(Math.max(0, end - consumed));
                onInput({ currentTarget: el, isComposing: event.isComposing } as InputEvent & { currentTarget: HTMLInputElement });
                consumed = next.length - el.value.length;
                raw = next;
                el.setSelectionRange(el.value.length, el.value.length);
              }
            });
          }}
          class="suggest-input"
          role="combobox"
          aria-expanded={count() > 0}
          aria-controls="sg-list"
          aria-autocomplete="list"
          value={query()}
          placeholder={def().placeholder}
          spellcheck={false}
          autocomplete="off"
          aria-label={def().placeholder}
          aria-activedescendant={count() ? optionId(sel()) : undefined}
          onInput={onInput}
          onKeyDown={onKey}
        />
        <kbd class="palette-esc" aria-hidden="true">esc</kbd>
      </div>
      <div class="palette-scopes" role="tablist" aria-label="Search scope">
        <For each={SCOPES}>
          {(s) => (
            <button
              type="button"
              role="tab"
              class="palette-scope"
              id={`sg-scope-${s.id}`}
              aria-selected={scope() === s.id}
              classList={{ 'is-active': scope() === s.id }}
              tabindex="-1"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => switchTo(s.id)}
            >
              {s.label}
              <span class="palette-scope-key" aria-hidden="true">{s.prefix}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={count()} fallback={<div class="suggest-empty" role="status">{result().p.emptyText}</div>}>
        <VirtualList
          class="suggest-list"
          items={model().rows}
          rowHeight={rowHeight()}
          padding={4}
          role="listbox"
          aria-label={def().label}
          ref={(h) => {
            list = h;
            h.element.id = 'sg-list';
          }}
        >
          {(row) =>
            row.kind === 'head' ? (
              <div class="suggest-head" role="group" aria-labelledby={`sg-head-${row.id}`} aria-owns={headOwns(row)}>
                <span id={`sg-head-${row.id}`} class="suggest-head-label">{row.label}</span>
              </div>
            ) : (
              <div
                id={optionId(row.option)}
                class="suggest-item"
                role="option"
                aria-selected={sel() === row.option}
                aria-posinset={row.option + 1}
                aria-setsize={count()}
                classList={{ 'is-selected': sel() === row.option }}
                onPointerMove={() => sel() !== row.option && setSel(row.option)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => choose(row.option, { mod: e.metaKey || e.ctrlKey, alt: e.altKey, shift: e.shiftKey })}
              >
                {result().p.render(row.item, result().q)}
              </div>
            )
          }
        </VirtualList>
      </Show>
      <div class="suggest-footer">
        <span class="suggest-count" role="status">{countText()}</span>
        <div class="suggest-hints">
          <For each={hints()}>
            {(h) => (
              <span class="suggest-hint">
                <kbd class="kbd">{h.key}</kbd>
                {h.label}
              </span>
            )}
          </For>
        </div>
        <Show when={result().q.trim()}>
          <span class="suggest-timing" title="Time to filter for the last keystroke">{result().ms.toFixed(1)} ms</span>
        </Show>
      </div>
    </div>
  );
}
