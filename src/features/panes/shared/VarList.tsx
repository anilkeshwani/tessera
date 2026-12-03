import { createMemo, createSignal, For, onCleanup, onMount, type JSX } from 'solid-js';
import { rowAt, rowOffsets } from '../search/searchLogic';

export interface VarListHandle {
  scrollToIndex(index: number): void;
  element: HTMLDivElement;
}

/**
 * Windowed list whose rows have known, differing heights (file headers and match rows). Rows are
 * positioned with transforms and keyed by item identity.
 */
export function VarList<T extends object>(props: {
  items: T[];
  heightOf: (item: T) => number;
  children: (item: T, index: () => number) => JSX.Element;
  class?: string;
  ref?: (h: VarListHandle) => void;
  tabIndex?: number;
  onKeyDown?: (e: KeyboardEvent) => void;
  'aria-label'?: string;
}) {
  let el!: HTMLDivElement;
  const [top, setTop] = createSignal(0);
  const [height, setHeight] = createSignal(600);
  const layout = createMemo(() => {
    const items = props.items;
    const offsets = rowOffsets(items.map((it) => props.heightOf(it)));
    const index = new Map<T, number>();
    items.forEach((it, i) => index.set(it, i));
    return { offsets, index };
  });
  const visible = createMemo(() => {
    const { offsets } = layout();
    const n = props.items.length;
    const start = Math.max(0, rowAt(offsets, top()) - 6);
    const end = Math.min(n, rowAt(offsets, top() + height()) + 7);
    return props.items.slice(start, end);
  });

  let raf = 0;
  onMount(() => {
    setHeight(el.clientHeight || 600);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    onCleanup(() => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    });
    props.ref?.({
      element: el,
      scrollToIndex(index) {
        const { offsets } = layout();
        const y = offsets[index];
        const h = offsets[index + 1] - y;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + h > el.scrollTop + el.clientHeight) el.scrollTop = y + h - el.clientHeight;
        setTop(el.scrollTop);
      },
    });
  });

  return (
    <div
      ref={el}
      class={`ps-vl ${props.class ?? ''}`}
      tabIndex={props.tabIndex}
      onKeyDown={props.onKeyDown}
      aria-label={props['aria-label']}
      role="listbox"
      onScroll={() => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          setTop(el.scrollTop);
        });
      }}
    >
      <div class="ps-vl-sizer" style={{ height: `${layout().offsets[props.items.length] ?? 0}px` }}>
        <For each={visible()}>
          {(item) => {
            const index = () => layout().index.get(item) ?? 0;
            return (
              <div class="ps-vl-row" style={{ transform: `translateY(${layout().offsets[index()]}px)`, height: `${props.heightOf(item)}px` }}>
                {props.children(item, index)}
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
