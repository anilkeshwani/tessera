import { createSignal, onCleanup, type Accessor } from 'solid-js';
import { watchLayout } from '@/core/skin/layout';
import './panes.css';

/** Pane width at which hits switch to concordance lines; a token so a skin can move it. */
const BREAKPOINT_TOKEN = '--sr-concordance-min-width';
const FALLBACK_PX = 420;

function breakpoint(el: HTMLElement): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(BREAKPOINT_TOKEN));
  return Number.isFinite(v) && v > 0 ? v : FALLBACK_PX;
}

/**
 * True while `searchResults: concordance` is on and the search pane is at least as wide as the
 * breakpoint token. A custom property cannot drive a container query, so a ResizeObserver compares
 * the pane's width with the token instead. Call inside a component.
 */
export function createConcordance(el: () => HTMLElement | undefined): Accessor<boolean> {
  const [on, setOn] = createSignal(false);
  const [wide, setWide] = createSignal(false);
  let ro: ResizeObserver | null = null;
  let disposed = false;
  const stop = () => {
    ro?.disconnect();
    ro = null;
    setWide(false);
  };
  const start = () => {
    if (disposed || !on()) return;
    const target = el();
    if (!target || ro || typeof ResizeObserver === 'undefined') return;
    ro = new ResizeObserver((entries) => {
      const w = entries[entries.length - 1].contentRect.width;
      setWide(w >= breakpoint(target));
    });
    ro.observe(target);
  };
  const unwatch = watchLayout('searchResults', (v) => {
    setOn(v === 'concordance');
    if (v === 'concordance') queueMicrotask(start);
    else stop();
  });
  onCleanup(() => {
    disposed = true;
    unwatch();
    stop();
  });
  return () => on() && wide();
}
