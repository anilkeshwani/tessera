export function installFocusTile(): () => void {
  const containers = '.ws-group, .ws-sidebar, .mb-main, .mb-drawer, .modal, .sheet';
  const attribute = 'data-focus-within';
  let current: Element | null = null;
  let disposed = false;

  document.querySelectorAll(`[${attribute}="true"]`).forEach((element) => element.removeAttribute(attribute));

  const update = () => {
    if (disposed) return;
    const active = document.activeElement;
    const next = active?.isConnected && active !== document.body && active !== document.documentElement
      ? active.closest(containers)
      : null;
    if (current === next) return;
    current?.removeAttribute(attribute);
    current = next;
    current?.setAttribute(attribute, 'true');
  };

  // During focusout, activeElement can still name the old target or temporarily be body.
  const onFocusOut = () => queueMicrotask(update);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', onFocusOut);

  // Removing a focused node need not dispatch focusout (a pane closed from a key or a click), so the
  // frame after each key or click checks again. A document-wide MutationObserver would run on every
  // editor keystroke instead.
  let frame = 0;
  const recheck = () => {
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), update()));
  };
  window.addEventListener('keydown', recheck, { capture: true, passive: true });
  window.addEventListener('pointerdown', recheck, { capture: true, passive: true });
  update();

  return () => {
    disposed = true;
    document.removeEventListener('focusin', update);
    document.removeEventListener('focusout', onFocusOut);
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', recheck, { capture: true });
    window.removeEventListener('pointerdown', recheck, { capture: true });
    current?.removeAttribute(attribute);
    current = null;
  };
}
