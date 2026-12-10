import { createComponent, createMemo, createResource, untrack, type Component, type ComponentProps, type JSX } from 'solid-js';

/**
 * Solid's `lazy()` with one load per instance. `lazy()` shares a single resource owned by the first
 * instance, so when that instance is disposed before the chunk arrives (an editor widget redrawn
 * while the code loads), every other instance waiting in a Suspense boundary stays empty for good.
 */
export function lazyComponent<T extends Component<any>>(fn: () => Promise<{ default: T }>): T {
  let pending: Promise<T> | undefined;
  let loaded: T | undefined;
  const load = () =>
    (pending ??= fn().then(
      (m) => (loaded = m.default),
      (err) => {
        pending = undefined;
        throw err;
      },
    ));
  return ((props: ComponentProps<T>) => {
    if (loaded) return untrack(() => createComponent(loaded!, props));
    const [comp] = createResource(load);
    return createMemo(() => {
      const C = comp();
      return C ? untrack(() => createComponent(C, props)) : undefined;
    }) as unknown as JSX.Element;
  }) as T;
}
