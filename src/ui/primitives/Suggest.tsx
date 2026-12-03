import { createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { SuggestOptions } from '../api';
import { VirtualList, type VirtualListHandle } from './VirtualList';

const rowHeight = () => (window.matchMedia('(max-width: 700px)').matches ? 52 : 40);

/** Body of the fuzzy picker dialog. Items are recomputed on each input, debounced for async sources. */
export function SuggestView<T>(props: { opts: SuggestOptions<T>; close: () => void }) {
  const [query, setQuery] = createSignal(props.opts.initialQuery ?? '');
  const [items, setItems] = createSignal<T[]>([]);
  const [sel, setSel] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  let list: VirtualListHandle | undefined;
  let seq = 0;

  const refresh = async (q: string) => {
    const my = ++seq;
    let r: T[] | Promise<T[]>;
    try {
      r = props.opts.items(q);
    } catch (err) {
      console.error('suggest items failed', err);
      r = [];
    }
    if (r instanceof Promise) {
      setLoading(true);
      try {
        r = await r;
      } catch (err) {
        console.error('suggest items failed', err);
        r = [];
      }
      if (my !== seq) return;
      setLoading(false);
    }
    setItems(() => r as T[]);
    setSel(0);
    list?.scrollToIndex(0, 'start');
  };

  createEffect(on(query, (q) => void refresh(q)));

  const choose = (i: number, e: { mod: boolean; alt: boolean; shift: boolean }) => {
    const it = items()[i];
    if (it === undefined) return;
    props.close();
    props.opts.onChoose(it, e);
  };

  const onKey = (e: KeyboardEvent) => {
    const n = items().length;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      if (n) setSel((s) => (s + 1) % n);
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      if (n) setSel((s) => (s - 1 + n) % n);
    } else if (e.key === 'PageDown') setSel((s) => Math.min(n - 1, s + 10));
    else if (e.key === 'PageUp') setSel((s) => Math.max(0, s - 10));
    else if (e.key === 'Enter') {
      if (e.isComposing) return;
      choose(sel(), { mod, alt: e.altKey, shift: e.shiftKey });
    } else return;
    e.preventDefault();
    e.stopPropagation();
    list?.scrollToIndex(sel());
  };

  onCleanup(() => seq++);

  return (
    <div class="suggest">
      <div class="suggest-input-row">
        <input
          ref={(el) => {
            queueMicrotask(() => {
              el.focus();
              el.select();
            });
          }}
          class="suggest-input"
          value={query()}
          placeholder={props.opts.placeholder ?? 'Type to search'}
          spellcheck={false}
          autocomplete="off"
          aria-label={props.opts.placeholder ?? 'Search'}
          aria-activedescendant={`sg-${sel()}`}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onKey}
        />
        <Show when={loading()}>
          <span class="suggest-spinner" />
        </Show>
      </div>
      <Show
        when={items().length}
        fallback={<div class="suggest-empty">{props.opts.emptyText ?? 'No matches'}</div>}
      >
        <VirtualList
          class="suggest-list"
          items={items()}
          rowHeight={rowHeight()}
          padding={4}
          role="listbox"
          ref={(h) => (list = h)}
        >
          {(item, index) => (
            <div
              id={`sg-${index()}`}
              class="suggest-item"
              role="option"
              aria-selected={sel() === index()}
              classList={{ 'is-selected': sel() === index() }}
              onPointerMove={() => sel() !== index() && setSel(index())}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => choose(index(), { mod: e.metaKey || e.ctrlKey, alt: e.altKey, shift: e.shiftKey })}
            >
              {props.opts.render(item, query())}
            </div>
          )}
        </VirtualList>
      </Show>
      <Show when={props.opts.instructions?.length}>
        <div class="suggest-footer">
          <For each={props.opts.instructions}>
            {(ins) => (
              <span class="suggest-hint">
                <kbd class="kbd">{ins.key}</kbd>
                {ins.label}
              </span>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
