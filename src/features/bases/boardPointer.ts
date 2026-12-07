export type Point = { x: number; y: number };

export function edgeStep(point: number, from: number, to: number): number {
  if (point < from || point > to) return 0;
  const margin = Math.min(48, (to - from) / 3);
  if (point < from + margin) return -Math.ceil((from + margin - point) / 3);
  if (point > to - margin) return Math.ceil((point - to + margin) / 3);
  return 0;
}

export function trackBoardPointer(event: PointerEvent, callbacks: {
  start: (point: Point) => void;
  move: (point: Point) => boolean;
  drop: (point: Point) => void;
  cancel: () => void;
}) {
  const id = event.pointerId;
  const origin = { x: event.clientX, y: event.clientY };
  let point = origin;
  let active = false;
  let frame = 0;
  const render = () => {
    frame = 0;
    if (callbacks.move(point)) frame = requestAnimationFrame(render);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    point = { x: e.clientX, y: e.clientY };
    if (!active) {
      if (Math.hypot(point.x - origin.x, point.y - origin.y) < 5) return;
      active = true;
      callbacks.start(origin);
    }
    if (e.cancelable) e.preventDefault();
    if (!frame) frame = requestAnimationFrame(render);
  };
  const suppressClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    cleanup();
    if (!active) return callbacks.cancel();
    window.addEventListener('click', suppressClick, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
    callbacks.drop({ x: e.clientX, y: e.clientY });
  };
  const cancel = () => {
    cleanup();
    callbacks.cancel();
  };
  const pointerCancel = (e: PointerEvent) => { if (e.pointerId === id) cancel(); };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancel();
  };
  const cleanup = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', pointerCancel);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', cancel);
  };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', pointerCancel);
  window.addEventListener('keydown', key, true);
  window.addEventListener('blur', cancel);
  return cancel;
}
