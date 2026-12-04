import { For, Show } from 'solid-js';
import { linkTypeColor } from '@/core/metadata/linkTypes';

export interface LinkTypeCount {
  name: string;
  count: number;
}

/** Counts link types, sorted by name. */
export function countTypes(types: Iterable<string | undefined>): LinkTypeCount[] {
  const map = new Map<string, number>();
  for (const t of types) if (t) map.set(t, (map.get(t) ?? 0) + 1);
  return [...map].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

/** A link type label tinted with the type's color, as in the graph. */
export function TypeChip(props: { type: string }) {
  return (
    <span class="ps-type-chip" style={{ '--ps-type': linkTypeColor(props.type) }} data-link-type={props.type}>
      {props.type}
    </span>
  );
}

/** Chips that narrow a list to one link type. Renders nothing when no link is typed. */
export function TypeFilter(props: { types: LinkTypeCount[]; value: string | null; onChange: (type: string | null) => void }) {
  return (
    <Show when={props.types.length}>
      <div class="ps-type-filter" role="group" aria-label="Filter by link type">
        <button type="button" class="ps-type-option" classList={{ 'is-active': props.value === null }} aria-pressed={props.value === null} onClick={() => props.onChange(null)}>
          All
        </button>
        <For each={props.types}>
          {(t) => (
            <button
              type="button"
              class="ps-type-option"
              classList={{ 'is-active': props.value === t.name }}
              style={{ '--ps-type': linkTypeColor(t.name) }}
              aria-pressed={props.value === t.name}
              data-link-type={t.name}
              onClick={() => props.onChange(props.value === t.name ? null : t.name)}
            >
              <span class="ps-type-dot" aria-hidden="true" />
              {t.name}
              <span class="ps-type-count">{t.count}</span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}
