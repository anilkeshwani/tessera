import { createComputed, createMemo, createSignal, onCleanup, type Accessor, type Setter } from 'solid-js';

/** A list entry that stays the same object while its key is in the list. `item` is the latest value for the key. */
export interface Keyed<T> {
  readonly key: string;
  readonly item: Accessor<T>;
}

type Handle<T> = Keyed<T> & { set: Setter<T>; next: T };

/**
 * Evaluation rebuilds every row object, so a `For` over the rows remounts each one. A `For` over
 * these handles keeps one subtree per key and updates it in place, which keeps focus and open editors.
 * Keys should be unique: a later duplicate takes the place of the earlier one.
 *
 * While `hold` is true, handles that stay keep their previous order and new ones go last: moving
 * a node that holds focus blurs it, which would close an editor inside a row that a sort moves.
 * Callers that hold must position entries by index, not by document order.
 */
export function keyedList<T>(list: Accessor<readonly T[]>, key: (item: T) => string, hold?: Accessor<boolean>): Accessor<Keyed<T>[]> {
  let handles = new Map<string, Handle<T>>();
  const keyed = createMemo(() => {
    const next = new Map<string, Handle<T>>();
    if (hold?.()) {
      const present = new Set(list().map(key));
      for (const [k, handle] of handles) if (present.has(k)) next.set(k, handle);
    }
    for (const value of list()) {
      const k = key(value);
      let handle = handles.get(k);
      if (!handle) {
        const [item, set] = createSignal(value);
        handle = { key: k, item, set, next: value };
      }
      handle.next = value;
      if (!hold?.()) next.delete(k);
      next.set(k, handle);
    }
    handles = next;
    return [...next.values()];
  });
  // Pure computations run before render effects, so subtrees read the new values in the same update.
  createComputed(() => {
    for (const handle of keyed()) handle.set(() => handle.next);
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
