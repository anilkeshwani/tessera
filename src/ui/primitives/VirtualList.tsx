import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';

export interface VirtualListHandle {
  /** `topInset` is the height in px of anything pinned over the top of the viewport (sticky rows). */
  scrollToIndex(index: number, align?: 'auto' | 'center' | 'start', topInset?: number): void;
  element: HTMLDivElement;
}

export interface VirtualListProps<T> {
  items: T[];
  /**
   * Row height in px. A number applies to every row; a function gives each row its own height.
   * Every row must render at exactly its height.
   */
  rowHeight: number | ((item: T, index: number) => number);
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
  /**
   * Content pinned to the top of the viewport (`position: sticky` inside the scroller, so wheel
   * events over it scroll the list natively). It receives the current scroll offset.
   */
  overlay?: (scrollTop: () => number) => JSX.Element;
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

  // Prefix sums of the row heights, for variable heights only: offsets[i] is the top of row i.
  const offsets = createMemo(() => {
    const h = props.rowHeight;
    if (typeof h === 'number') return null;
    const items = props.items;
    const out = new Float64Array(items.length + 1);
    for (let i = 0; i < items.length; i++) out[i + 1] = out[i] + h(items[i], i);
    return out;
  });
  const top = (i: number) => offsets()?.[i] ?? i * (props.rowHeight as number);
  const heightOf = (i: number) => {
    const o = offsets();
    return o ? o[i + 1] - o[i] : (props.rowHeight as number);
  };
  /** The row at offset `y` from the top of the first row. */
  const rowAt = (o: Float64Array, y: number) => {
    let lo = 0;
    let hi = o.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (o[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const range = createMemo(() => {
    const o = offsets();
    const y = scrollTop() - pad();
    if (o) {
      if (props.items.length === 0) return { start: 0, end: 0 };
      const start = Math.max(0, rowAt(o, y) - overscan());
      const end = Math.min(props.items.length, rowAt(o, y + height()) + 1 + overscan());
      return { start, end };
    }
    const h = props.rowHeight as number;
    const start = Math.max(0, Math.floor(y / h) - overscan());
    const end = Math.min(props.items.length, Math.ceil((y + height()) / h) + overscan());
    return { start, end };
  });
  // Rows are keyed by item identity, so a row's DOM survives while it stays in view, also across
  // a new items array that reuses item objects. Primitive items (which may repeat) get a fresh row per render.
  const rowCache = new WeakMap<object, { item: T; index: number }>();
  const rows = createMemo(() => {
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
      scrollToIndex(index, align = 'auto', topInset = 0) {
        const h = heightOf(index);
        const at = pad() + top(index);
        if (align === 'start') el.scrollTop = at - topInset;
        else {
          const view = el.clientHeight;
          if (align === 'center') el.scrollTop = at - view / 2 + h / 2;
          else if (at - topInset < el.scrollTop) el.scrollTop = at - topInset;
          else if (at + h > el.scrollTop + view) el.scrollTop = at + h - view;
        }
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
      <div class="vlist-sizer" style={{ height: `${top(props.items.length) + pad() * 2}px` }}>
        <Show when={props.overlay}>{(overlay) => <div class="vlist-overlay">{overlay()(scrollTop)}</div>}</Show>
        <For each={rows()}>
          {(row) => {
            // Reading rows() re-evaluates the position when the window shifts.
            const index = () => (rows(), row.index);
            return (
              <div class="vlist-row" style={{ transform: `translateY(${pad() + top(index())}px)`, height: `${heightOf(index())}px` }}>
                {props.children(row.item, index)}
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
