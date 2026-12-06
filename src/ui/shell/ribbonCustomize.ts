import type { Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { parseRibbonCustomization } from '@/core/settings';
import type { MenuItem } from '../api';
import { hideTooltip } from '../primitives/Tooltip';
import { isDefaultRibbon, manageMenu, mergeRibbonOrder, moveRibbonItem, orderedRibbonItems, type RibbonItem } from './ribbonModel';

export function ribbonOrderAfterMove(defaults: readonly string[], saved: readonly string[], id: string, neighbor: string, after: boolean): string[] | null {
  const current = mergeRibbonOrder(defaults, saved);
  const next = moveRibbonItem(defaults, saved, id, neighbor, after);
  if (next.every((id, i) => id === current[i])) return null;
  // Saved ids form a prefix. Keep existing preferences, but leave the unchanged default suffix
  // unsaved so later plugins can join it at their default positions.
  const positions = new Map(defaults.map((id, i) => [id, i]));
  const pinned = new Set(saved);
  let end = next.length;
  let position = defaults.length;
  while (end) {
    const id = next[end - 1];
    const index = positions.get(id);
    if (pinned.has(id) || index === undefined || index >= position) break;
    position = index;
    end--;
  }
  return next.slice(0, end);
}

export function installRibbonCustomization(app: App, bar: HTMLElement, defaults: Accessor<RibbonItem[]>, live: HTMLElement) {
  const config = () => app.settings.store.appearance.ribbonCustomization;
  const all = () => orderedRibbonItems(defaults(), config().order, (i) => i.id);
  const visible = () => all().filter((i) => !config().hidden.includes(i.id));
  let cancel = () => {};
  let disposed = false;
  const announce = (message: string) => {
    live.textContent = live.textContent === message ? message + '\u200b' : message;
  };

  const focus = (id: string) => {
    const button = [...bar.querySelectorAll<HTMLButtonElement>('[data-ribbon-item]')].find((b) => b.dataset.ribbonItem === id);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  };
  const move = (id: string, neighbor: string, after: boolean) => {
    const order = ribbonOrderAfterMove(defaults().map((i) => i.id), config().order, id, neighbor, after);
    if (!order) return;
    app.settings.set('appearance', 'ribbonCustomization', 'order', order);
    const list = visible();
    const index = list.findIndex((i) => i.id === id);
    focus(id);
    if (index >= 0) announce(`${list[index].title} moved to position ${index + 1} of ${list.length}`);
  };
  const step = (id: string, direction: number) => {
    const list = visible();
    const index = list.findIndex((i) => i.id === id);
    const neighbor = list[index + direction];
    if (index >= 0 && neighbor) move(id, neighbor.id, direction > 0);
    else if (index >= 0) announce(`${list[index].title} is already ${direction < 0 ? 'first' : 'last'}`);
  };
  const toggle = (id: string) => {
    const hidden = config().hidden;
    app.settings.set('appearance', 'ribbonCustomization', 'hidden', hidden.includes(id) ? hidden.filter((v) => v !== id) : [...hidden, id]);
    // The menu restores focus only when its original anchor still exists.
    if (!bar.contains(document.activeElement)) queueMicrotask(() => bar.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus());
  };
  const menu = (target: Element, at: { x: number; y: number }) => {
    if (disposed || bar.classList.contains('is-dragging')) return;
    cancel();
    hideTooltip();
    const id = target.closest<HTMLElement>('[data-ribbon-item]')?.dataset.ribbonItem;
    const item = all().find((i) => i.id === id);
    const items: MenuItem[] = [];
    if (item) {
      const list = visible();
      const index = list.findIndex((i) => i.id === id);
      items.push(
        { label: `Hide ${item.title}`, onClick: () => toggle(item.id) },
        { label: 'Move up', disabled: index <= 0, onClick: () => step(item.id, -1) },
        { label: 'Move down', disabled: index < 0 || index === list.length - 1, onClick: () => step(item.id, 1) },
        { type: 'separator' },
      );
    }
    items.push(
      ...all().map((i) => ({ label: i.title, checked: !config().hidden.includes(i.id), onClick: () => toggle(i.id) })),
      { type: 'separator' },
      { label: 'Sidebar toggle', checked: config().showSidebarToggle, onClick: () => app.settings.set('appearance', 'ribbonCustomization', 'showSidebarToggle', !config().showSidebarToggle) },
      { type: 'separator' },
      { label: 'Reset ribbon', disabled: isDefaultRibbon(defaults().map((i) => i.id), config()), onClick: () => app.settings.set('appearance', 'ribbonCustomization', parseRibbonCustomization(undefined)) },
      { label: 'Hide ribbon', onClick: () => {
        app.settings.set('appearance', 'showRibbon', false);
        app.ui.notice('Ribbon hidden. Run "Toggle ribbon" from the command palette or the View menu to show it again.');
      } },
    );
    app.ui.menu(items, at);
  };
  const key = (e: KeyboardEvent, button: HTMLButtonElement) => {
    if (disposed || !button.isConnected) return;
    delete bar.dataset.dragged;
    hideTooltip();
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const rect = button.getBoundingClientRect();
      menu(button, { x: rect.right, y: rect.top });
    } else step(button.dataset.ribbonItem!, e.key === 'ArrowUp' ? -1 : 1);
  };

  const drag = (button: HTMLButtonElement, events: Event[]) => {
    if (disposed || !button.isConnected) return;
    cancel();
    const start = events[0] as PointerEvent;
    const touch = start.pointerType === 'touch';
    const hold = 400;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const zone = button.parentElement!;
    const id = button.dataset.ribbonItem!;
    const children = [...zone.querySelectorAll<HTMLButtonElement>('.ws-ribbon-btn')];
    let bounds: DOMRect;
    let rects: { id: string; top: number; bottom: number }[];
    let maxScroll = 0;
    let x = start.clientX;
    let y = start.clientY;
    let active = false;
    let ended = false;
    let raf = 0;
    let lastFrame = 0;
    const indicator = document.createElement('div');
    indicator.className = 'ws-ribbon-insert';
    indicator.setAttribute('aria-hidden', 'true');
    const measure = () => {
      bounds = zone.getBoundingClientRect();
      maxScroll = zone.scrollHeight - zone.clientHeight;
      rects = children.filter((b) => b !== button).map((b) => {
        const r = b.getBoundingClientRect();
        return { id: b.dataset.ribbonItem!, top: r.top - bounds.top + zone.scrollTop, bottom: r.bottom - bounds.top + zone.scrollTop };
      });
    };
    measure();
    const inside = () => x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    const insertion = () => {
      const at = y - bounds.top + zone.scrollTop;
      const index = rects.findIndex((r) => at < (r.top + r.bottom) / 2);
      return index < 0 ? rects.length : index;
    };
    const paint = (time: number) => {
      raf = 0;
      if (!active || ended) return;
      button.classList.add('is-dragging');
      bar.classList.add('is-dragging');
      if (!indicator.isConnected) zone.append(indicator);
      indicator.hidden = !inside();
      const index = insertion();
      const pos = rects[index]?.top ?? rects.at(-1)?.bottom ?? 0;
      indicator.style.setProperty('--ribbon-drop-y', `${pos}px`);
      const edge = Math.min(40, bounds.height / 4);
      const speed = inside() ? y < bounds.top + edge ? -1 : y > bounds.bottom - edge ? 1 : 0 : 0;
      if (speed && (speed < 0 ? zone.scrollTop > 0 : zone.scrollTop < maxScroll)) {
        zone.scrollTop += speed * Math.min(32, time - (lastFrame || time - 16)) * 0.45;
        raf = requestAnimationFrame(paint);
      }
      lastFrame = time;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };
    const scroll = () => {
      if (!active) { finish(); return; }
      measure(); schedule();
    };
    const finish = (commit = false) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      button.removeEventListener('pointermove', pointer);
      button.removeEventListener('pointerup', pointer);
      button.removeEventListener('pointercancel', pointer);
      button.removeEventListener('lostpointercapture', lost);
      zone.removeEventListener('scroll', scroll);
      zone.removeEventListener('touchmove', preventPan);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', lost);
      window.removeEventListener('resize', lost);
      observer.disconnect();
      if (button.hasPointerCapture(start.pointerId)) button.releasePointerCapture(start.pointerId);
      indicator.remove();
      button.classList.remove('is-dragging');
      bar.classList.remove('is-dragging');
      hideTooltip();
      if (active) {
        if (commit && inside() && rects.length) {
          const index = insertion();
          move(id, (rects[index] ?? rects[rects.length - 1]).id, index === rects.length);
        } else {
          focus(id);
          announce(`${button.getAttribute('aria-label')} move canceled`);
        }
      }
      cancel = () => {};
    };
    const lost = () => finish();
    const escape = (event: KeyboardEvent) => {
      if (active && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    };
    const activate = () => {
      if (ended || active) return;
      active = true;
      bar.dataset.dragged = '';
      button.classList.add('is-dragging');
      bar.classList.add('is-dragging');
      hideTooltip();
      schedule();
    };
    // Browsers fix touch-action at pointerdown, so an active long press must also cancel panning.
    const preventPan = (event: TouchEvent) => { if (active && event.cancelable) event.preventDefault(); };
    const pointer = (event: PointerEvent) => {
      if (event.pointerId !== start.pointerId || ended) return;
      x = event.clientX; y = event.clientY;
      if (!active && event.type === 'pointermove') {
        if (touch && event.timeStamp - start.timeStamp >= hold) activate();
        if (Math.hypot(x - start.clientX, y - start.clientY) >= 5) {
          if (touch && !active) { finish(); return; }
          activate();
        }
      }
      if (event.type === 'pointerup') finish(true);
      else if (event.type === 'pointercancel') finish();
      else schedule();
    };
    const observer = new MutationObserver(() => {
      if (children.some((b) => b.parentElement !== zone) || children.length !== zone.querySelectorAll('.ws-ribbon-btn').length) finish();
    });
    observer.observe(zone, { childList: true });
    cancel = lost;
    button.addEventListener('pointermove', pointer);
    button.addEventListener('pointerup', pointer);
    button.addEventListener('pointercancel', pointer);
    button.addEventListener('lostpointercapture', lost);
    zone.addEventListener('scroll', scroll, { passive: true });
    if (touch) zone.addEventListener('touchmove', preventPan, { passive: false });
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', lost);
    window.addEventListener('resize', lost);
    for (const event of events.slice(1)) {
      if (event instanceof KeyboardEvent) escape(event);
      else if (event instanceof PointerEvent) pointer(event);
      else if (event.type === 'scroll') scroll();
    }
    if (touch && !ended && !active) timer = setTimeout(activate, Math.max(0, hold - (performance.now() - start.timeStamp)));
  };
  return { menu, key, drag, cancel: () => cancel(), manage: (at: { x: number; y: number }) => { if (!disposed) app.ui.menu(manageMenu(app), at); }, dispose: () => { disposed = true; cancel(); } };
}
