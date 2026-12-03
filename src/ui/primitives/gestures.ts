/**
 * Calls `fn` after a touch is held still for `ms`. Returns pointer handlers to spread onto an
 * element: `<div {...longPress((p) => app.ui.menu(items, p))}/>`. Mouse input is ignored, since
 * desktop uses the contextmenu event.
 */
export function longPress(fn: (at: { x: number; y: number }) => void, ms = 480) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start = { x: 0, y: 0 };
  let fired = false;
  const cancel = () => clearTimeout(timer);
  return {
    onPointerDown(e: PointerEvent) {
      if (e.pointerType === 'mouse') return;
      fired = false;
      start = { x: e.clientX, y: e.clientY };
      cancel();
      timer = setTimeout(() => {
        fired = true;
        navigator.vibrate?.(8);
        swallowNextClick();
        fn(start);
      }, ms);
    },
    onPointerMove(e: PointerEvent) {
      if (Math.abs(e.clientX - start.x) > 8 || Math.abs(e.clientY - start.y) > 8) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    /** Swallows the click that follows a long press, and the native context menu on touch. */
    'oncapture:click'(e: MouseEvent) {
      if (fired) {
        e.preventDefault();
        e.stopPropagation();
        fired = false;
      }
    },
  };
}

/**
 * The click that follows lifting the finger lands on whatever the long press opened (a sheet's
 * backdrop, say) and would close it at once. Drop a click that arrives right after the finger
 * lifts; later taps on the opened menu go through.
 */
function swallowNextClick(): void {
  let t: ReturnType<typeof setTimeout> | undefined;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const done = () => {
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerup', lifted, true);
    window.removeEventListener('pointercancel', lifted, true);
    clearTimeout(t);
  };
  const lifted = () => {
    clearTimeout(t);
    t = setTimeout(done, 300);
  };
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerup', lifted, true);
  window.addEventListener('pointercancel', lifted, true);
  t = setTimeout(done, 10_000);
}
