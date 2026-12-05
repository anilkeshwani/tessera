import { createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';

export type Anchor = HTMLElement | DOMRect | { x: number; y: number };

export interface PopoverProps {
  anchor: Anchor;
  onClose: () => void;
  onEscape?: () => void;
  /** Where to open relative to the anchor. Flips to the other side when there is no room. */
  placement?: 'bottom-start' | 'bottom-end' | 'right-start';
  class?: string;
  /** Accessible name of the dialog. */
  label: string;
  children: JSX.Element;
  /** Focus the first focusable element when opened. Default true. */
  autofocus?: boolean;
}

const MARGIN = 8;
const GAP = 4;
// Open popovers, innermost last. A click inside a nested popover must not close its parents.
const stack: HTMLElement[] = [];

function rectOf(a: Anchor): DOMRect {
  if (a instanceof HTMLElement) return a.getBoundingClientRect();
  if (a instanceof DOMRect) return a;
  return new DOMRect(a.x, a.y, 0, 0);
}

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const NAV_ITEMS = '[role="menuitem"]:not([aria-disabled="true"]), [role="option"]:not([aria-disabled="true"])';

/**
 * Floating panel for database editors. Portaled to the body with fixed positioning, so embeds
 * and scrollers never clip it; it flips and clamps to stay inside the window. Escape closes the
 * innermost popover; arrow keys move between menu items and options; Tab cycles inside it.
 */
export function Popover(props: PopoverProps) {
  let el!: HTMLDivElement;
  const [pos, setPos] = createSignal<{ left: number; top: number; maxHeight: number }>({ left: -9999, top: -9999, maxHeight: 400 });
  const previous = document.activeElement as HTMLElement | null;

  const place = () => {
    if (!el) return;
    const r = rectOf(props.anchor);
    const w = el.offsetWidth;
    const h = el.scrollHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left: number;
    let top: number;
    let maxHeight: number;
    if (props.placement === 'right-start') {
      left = r.right + GAP;
      if (left + w > vw - MARGIN) left = r.left - w - GAP;
      top = r.top;
      maxHeight = vh - 2 * MARGIN;
      if (top + Math.min(h, maxHeight) > vh - MARGIN) top = vh - MARGIN - Math.min(h, maxHeight);
    } else {
      left = props.placement === 'bottom-end' ? r.right - w : r.left;
      const below = vh - r.bottom - GAP - MARGIN;
      const above = r.top - GAP - MARGIN;
      if (h <= below || below >= above) {
        top = r.bottom + GAP;
        maxHeight = below;
      } else {
        maxHeight = above;
        top = r.top - GAP - Math.min(h, above);
      }
    }
    left = Math.max(MARGIN, Math.min(left, vw - w - MARGIN));
    top = Math.max(MARGIN, top);
    setPos({ left: Math.round(left), top: Math.round(top), maxHeight: Math.max(120, Math.floor(maxHeight)) });
  };

  onMount(() => {
    stack.push(el);
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const onDown = (e: PointerEvent) => {
      const i = stack.indexOf(el);
      const t = e.target as Node;
      if (stack.slice(i).some((p) => p.contains(t))) return;
      if (props.anchor instanceof HTMLElement && props.anchor.contains(t)) return;
      // Menus opened from inside a popover live outside it; clicks there must not close it.
      if ((t as HTMLElement).closest?.('.menu-layer, .modal-layer, .tooltip')) return;
      props.onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        props.onEscape?.();
        props.onClose();
      }
    };
    const onScroll = (e: Event) => {
      if (!el.contains(e.target as Node)) place();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    if (props.autofocus !== false) {
      queueMicrotask(() => {
        const target = el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>(FOCUSABLE);
        (target ?? el).focus({ preventScroll: true });
      });
    }
    onCleanup(() => {
      ro.disconnect();
      const i = stack.indexOf(el);
      if (i >= 0) stack.splice(i, 1);
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      if (previous && document.contains(previous) && (el.contains(document.activeElement) || document.activeElement === document.body)) previous.focus({ preventScroll: true });
    });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...el.querySelectorAll<HTMLElement>(NAV_ITEMS)];
      if (!items.length) return;
      const active = document.activeElement as HTMLElement | null;
      const isField = !!active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && !active.hasAttribute('data-nav-input');
      if (isField) return;
      e.preventDefault();
      const i = items.indexOf(active as HTMLElement);
      const next = e.key === 'ArrowDown' ? (i < 0 ? 0 : Math.min(items.length - 1, i + 1)) : i <= 0 ? (i < 0 ? items.length - 1 : 0) : i - 1;
      items[next].focus();
      items[next].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Tab') {
      const f = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && i === f.length - 1) {
        e.preventDefault();
        f[0].focus();
      }
    }
    e.stopPropagation();
  };

  return (
    <Portal>
      <div
        ref={el}
        class={`db-pop ${props.class ?? ''}`}
        role="dialog"
        aria-label={props.label}
        tabIndex={-1}
        style={{ left: `${pos().left}px`, top: `${pos().top}px`, 'max-height': `${pos().maxHeight}px` }}
        onKeyDown={onKeyDown}
      >
        {props.children}
      </div>
    </Portal>
  );
}

/** A list item inside a popover. Keyboard focusable, activated by Enter or Space. */
export function PopItem(props: {
  icon?: JSX.Element;
  label: JSX.Element;
  hint?: JSX.Element;
  checked?: boolean;
  danger?: boolean;
  role?: 'menuitem' | 'option';
  onSelect: (e: MouseEvent | KeyboardEvent) => void;
  class?: string;
  draggable?: boolean;
  onDragStart?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
  trailing?: JSX.Element;
}) {
  return (
    <div
      class={`db-pop-item ${props.class ?? ''}`}
      classList={{ 'is-danger': props.danger, 'is-checked': props.checked }}
      role={props.role ?? 'menuitem'}
      aria-checked={props.checked === undefined ? undefined : props.checked}
      tabIndex={0}
      draggable={props.draggable}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onClick={(e) => props.onSelect(e)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if ((e.target as HTMLElement) !== e.currentTarget) return;
          e.preventDefault();
          props.onSelect(e);
        }
      }}
    >
      {props.icon}
      <span class="db-pop-item-label">{props.label}</span>
      {props.hint !== undefined ? <span class="db-pop-item-hint">{props.hint}</span> : null}
      {props.trailing}
    </div>
  );
}
