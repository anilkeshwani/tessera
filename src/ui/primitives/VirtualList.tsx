import { createMemo, createSignal, For, onCleanup, onMount, type JSX } from 'solid-js';

export interface VirtualListHandle {
  scrollToIndex(index: number, align?: 'auto' | 'center' | 'start'): void;
  element: HTMLDivElement;
}

export interface VirtualListProps<T> {
  items: T[];
  /** Fixed row height in px. Every row must render at exactly this height. */
  rowHeight: number;
  children: (item: T, index: () => number) => JSX.Element;
  /** Extra rows rendered above and below the viewport. */
  overscan?: number;
  class?: string;
  ref?: (h: VirtualListHandle) => void;
  /** Padding at the top and bottom of the list, in px. */
  padding?: number;
  onScroll?: (top: number) => void;
  initialScroll?: number;
  role?: JSX.HTMLAttributes<HTMLDivElement>['role'];
  tabIndex?: number;
  onKeyDown?: (e: KeyboardEvent) => void;
  'aria-label'?: string;
}

/**
 * Windowed list for long collections (10k+ rows). Rows are absolutely positioned with
 * transforms and keyed by item identity, so scrolling recycles nothing but the slice.
 */
export function VirtualList<T>(props: VirtualListProps<T>) {
  let el!: HTMLDivElement;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(600);
  const pad = () => props.padding ?? 0;
  const overscan = () => props.overscan ?? 8;

  const range = createMemo(() => {
    const h = props.rowHeight;
    const start = Math.max(0, Math.floor((scrollTop() - pad()) / h) - overscan());
    const end = Math.min(props.items.length, Math.ceil((scrollTop() - pad() + height()) / h) + overscan());
    return { start, end };
  });
  // Rows are keyed by item identity, so a row's DOM survives while it stays in view.
  // Primitive items (which may repeat) get a fresh row per render.
  let rowCache = new WeakMap<object, { item: T; index: number }>();
  let lastItems: T[] | null = null;
  const rows = createMemo(() => {
    if (props.items !== lastItems) {
      rowCache = new WeakMap();
      lastItems = props.items;
    }
    const { start, end } = range();
    const out: { item: T; index: number }[] = [];
    for (let i = start; i < end; i++) {
      const item = props.items[i];
      if (item !== null && typeof item === 'object') {
        let r = rowCache.get(item);
        if (!r) rowCache.set(item, (r = { item, index: i }));
        r.index = i;
        out.push(r);
      } else out.push({ item, index: i });
    }
    return out;
  });

  let raf = 0;
  const onScroll = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      setScrollTop(el.scrollTop);
      props.onScroll?.(el.scrollTop);
    });
  };

  onMount(() => {
    setHeight(el.clientHeight || 600);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    if (props.initialScroll) {
      el.scrollTop = props.initialScroll;
      setScrollTop(el.scrollTop);
    }
    onCleanup(() => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    });
    props.ref?.({
      element: el,
      scrollToIndex(index, align = 'auto') {
        const h = props.rowHeight;
        const top = pad() + index * h;
        const view = el.clientHeight;
        if (align === 'start') el.scrollTop = top;
        else if (align === 'center') el.scrollTop = top - view / 2 + h / 2;
        else if (top < el.scrollTop) el.scrollTop = top;
        else if (top + h > el.scrollTop + view) el.scrollTop = top + h - view;
        setScrollTop(el.scrollTop);
      },
    });
  });

  return (
    <div
      ref={el}
      class={`vlist ${props.class ?? ''}`}
      onScroll={onScroll}
      role={props.role}
      tabIndex={props.tabIndex}
      onKeyDown={props.onKeyDown}
      aria-label={props['aria-label']}
    >
      <div class="vlist-sizer" style={{ height: `${props.items.length * props.rowHeight + pad() * 2}px` }}>
        <For each={rows()}>
          {(row) => {
            // Reading rows() re-evaluates the position when the window shifts.
            const index = () => (rows(), row.index);
            return (
              <div class="vlist-row" style={{ transform: `translateY(${pad() + index() * props.rowHeight}px)`, height: `${props.rowHeight}px` }}>
                {props.children(row.item, index)}
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
