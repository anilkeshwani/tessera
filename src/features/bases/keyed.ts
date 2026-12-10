import { createMemo, createSignal, onCleanup, type Accessor } from 'solid-js';

/** A list entry that stays the same object while its key is in the list. `item` is the latest value for the key. */
export interface Keyed<T> {
  readonly key: string;
  readonly item: Accessor<T>;
}

type Handle<T> = Keyed<T> & { value: T };

/**
 * Evaluation rebuilds every row object, so a `For` over the rows remounts each one. A `For` over
 * these handles keeps one subtree per key and updates it in place, which keeps focus and open editors.
 * Reading `item` subscribes to the whole list, which is cheap because only rendered subtrees read it,
 * and costs no signal per item in a 10,000-row list.
 * A repeated key gets an occurrence suffix (`k`, `k#2`, `k#3`) so every entry renders; the suffix
 * follows the entry's position among its duplicates.
 *
 * While `hold` is true, handles that stay keep their previous order and new ones go last: moving
 * a node that holds focus blurs it, which would close an editor inside a row that a sort moves.
 * Callers that hold must position entries by index, not by document order.
 */
export function keyedList<T>(list: Accessor<readonly T[]>, key: (item: T) => string, hold?: Accessor<boolean>): Accessor<Keyed<T>[]> {
  let handles = new Map<string, Handle<T>>();
  const keyed = createMemo(() => {
    const values = list();
    const seen = new Map<string, number>();
    const keys = values.map((value) => {
      const k = key(value);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      return n === 1 ? k : `${k}#${n}`;
    });
    const next = new Map<string, Handle<T>>();
    if (hold?.()) {
      const present = new Set(keys);
      for (const [k, handle] of handles) if (present.has(k)) next.set(k, handle);
    }
    values.forEach((value, i) => {
      const k = keys[i];
      let handle = handles.get(k);
      if (!handle) {
        const created: Handle<T> = { key: k, value, item: () => (keyed(), created.value) };
        handle = created;
      }
      handle.value = value;
      next.set(k, handle);
    });
    handles = next;
    return [...next.values()];
  });
  return keyed;
}

/** Tracks whether focus is inside an element, for `keyedList`'s `hold`. */
export function createFocusWithin(): { ref: (el: HTMLElement) => void; active: Accessor<boolean> } {
  const [active, setActive] = createSignal(false);
  const ref = (el: HTMLElement) => {
    const update = () => setActive(el.contains(document.activeElement));
    const leave = (e: FocusEvent) => setActive(el.contains(e.relatedTarget as Node | null));
    el.addEventListener('focusin', update);
    el.addEventListener('focusout', leave);
    onCleanup(() => {
      el.removeEventListener('focusin', update);
      el.removeEventListener('focusout', leave);
    });
  };
  return { ref, active };
}
