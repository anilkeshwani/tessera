import { createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';

const [tip, setTip] = createSignal<{ text: string; x: number; y: number; below: boolean } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let lastHide = 0;

/** Shows the tooltip for an element. Ignored for touch, since touch has no hover. */
export function showTooltip(el: Element, text: string, ev?: PointerEvent): void {
  if (ev && ev.pointerType !== 'mouse') return;
  clearTimeout(timer);
  // A tooltip that just closed reopens instantly when the pointer moves to a neighbor.
  const delay = Date.now() - lastHide < 400 ? 0 : 500;
  timer = setTimeout(() => {
    if (!el.isConnected) return;
    const r = el.getBoundingClientRect();
    const below = r.top < 48;
    setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
  }, delay);
}

export function hideTooltip(): void {
  clearTimeout(timer);
  if (tip()) lastHide = Date.now();
  setTip(null);
}

/** Wraps one element and shows `text` on hover after a short delay. */
export function Tooltip(props: { text: string; children: JSX.Element }) {
  onCleanup(hideTooltip);
  return (
    <span
      class="tooltip-anchor"
      onPointerEnter={(e) => props.text && showTooltip(e.currentTarget, props.text, e)}
      onPointerLeave={hideTooltip}
      onPointerDown={hideTooltip}
    >
      {props.children}
    </span>
  );
}

/** Mounted once by the UI layer. */
export function TooltipLayer() {
  return (
    <Show when={tip()}>
      {(t) => (
        <Portal>
          <div
            class="tooltip"
            classList={{ 'is-below': t().below }}
            style={{ left: `${t().x}px`, top: `${t().y}px` }}
            role="tooltip"
          >
            {t().text}
          </div>
        </Portal>
      )}
    </Show>
  );
}
