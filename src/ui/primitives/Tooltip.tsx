import { createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';

type Side = 'above' | 'below' | 'right';
const [tip, setTip] = createSignal<{ text: string; x: number; y: number; side: Side } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let lastHide = 0;
let anchor: Element | null = null;

/** Shows the tooltip for an element. Ignored for touch, since touch has no hover. */
export function showTooltip(el: Element, text: string, ev?: PointerEvent): void {
  if (ev && ev.pointerType !== 'mouse') return;
  anchor = el;
  clearTimeout(timer);
  // A tooltip that just closed reopens instantly when the pointer moves to a neighbor.
  const delay = Date.now() - lastHide < 400 ? 0 : 500;
  timer = setTimeout(() => {
    if (!el.isConnected) return;
    const r = el.getBoundingClientRect();
    // Vertical strips (the ribbon) mark themselves so their tooltips open beside the button.
    if (el.closest('[data-tooltip-side="right"]')) return setTip({ text, x: r.right + 8, y: r.top + r.height / 2, side: 'right' });
    const below = r.top < 48;
    setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, side: below ? 'below' : 'above' });
  }, delay);
}

export function hideTooltip(): void {
  anchor = null;
  clearTimeout(timer);
  if (tip()) lastHide = Date.now();
  setTip(null);
}

export function hideTooltipWithin(root: Element): void {
  if (anchor && root.contains(anchor)) hideTooltip();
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

/** Shifts a tooltip sideways so the window edge never cuts it off. */
function keepInView(el: HTMLElement): void {
  if (!el.isConnected) return;
  const margin = 6;
  const r = el.getBoundingClientRect();
  const over = r.right - (window.innerWidth - margin);
  const under = margin - r.left;
  const shift = under > 0 ? under : over > 0 ? -Math.min(over, r.left - margin) : 0;
  if (shift) el.style.left = `${parseFloat(el.style.left) + shift}px`;
  const vOver = r.bottom - (window.innerHeight - margin);
  if (vOver > 0) el.style.top = `${parseFloat(el.style.top) - vOver}px`;
  else if (r.top < margin) el.style.top = `${parseFloat(el.style.top) + margin - r.top}px`;
}

/** Mounted once by the UI layer. */
export function TooltipLayer() {
  return (
    <Show when={tip()}>
      {(t) => (
        <Portal>
          <div
            class="tooltip"
            classList={{ 'is-below': t().side === 'below', 'is-right': t().side === 'right' }}
            style={{ left: `${t().x}px`, top: `${t().y}px` }}
            role="tooltip"
            ref={(el) => requestAnimationFrame(() => keepInView(el))}
          >
            {t().text}
          </div>
        </Portal>
      )}
    </Show>
  );
}
