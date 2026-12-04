import { For, Show } from 'solid-js';
import type { RefChip } from './refs';

/** Decoration chips for a commit: HEAD, branches, remote branches and tags. */
export function RefChips(props: { chips: RefChip[]; max?: number }) {
  const max = () => props.max ?? 4;
  const shown = () => props.chips.slice(0, max());
  const rest = () => props.chips.slice(max());
  return (
    <span class="gh-chips">
      <For each={shown()}>{(c) => <span class={`gh-chip gh-chip-${c.kind}`}>{c.label}</span>}</For>
      <Show when={rest().length}>
        <span class="gh-chip gh-chip-more" title={rest().map((c) => c.label).join(', ')}>
          +{rest().length}
        </span>
      </Show>
    </span>
  );
}
