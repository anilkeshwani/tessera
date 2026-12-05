import { createEffect, createMemo, For, onCleanup, Show, splitProps, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '../Icon';
import { hideTooltip, showTooltip } from '../primitives/Tooltip';
import { wsOf } from './leafMenu';
import { clickView, orderedRibbonItems, ribbonItems, selectedView, viewCommand, withShortcut } from './ribbonModel';

type ButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { icon: string; label: string; tip?: string; badge?: number | null; selected?: boolean };

function RibbonButton(props: ButtonProps) {
  const [local, rest] = splitProps(props, ['icon', 'label', 'tip', 'badge', 'selected', 'class']);
  const count = () => (local.badge && local.badge > 0 ? local.badge : 0);
  return (
    <button
      type="button"
      tabindex={-1}
      {...rest}
      class={`ws-ribbon-btn ${local.class ?? ''}`}
      classList={{ 'is-selected': !!local.selected }}
      aria-label={count() ? `${local.label} (${count()})` : local.label}
      onPointerEnter={(e) => !e.buttons && !e.currentTarget.closest('[data-dragged]') && showTooltip(e.currentTarget, local.tip ?? local.label, e)}
      onPointerMove={(e) => {
        const bar = e.currentTarget.closest<HTMLElement>('[data-dragged]');
        if (bar && !e.buttons) {
          delete bar.dataset.dragged;
          showTooltip(e.currentTarget, local.tip ?? local.label, e);
        }
      }}
      onPointerLeave={hideTooltip}
      onPointerDown={hideTooltip}
    >
      <Icon name={local.icon} size={20} />
      <Show when={count()}>
        <span class="ws-ribbon-badge" aria-hidden="true">{count() > 99 ? '99+' : count()}</span>
      </Show>
    </button>
  );
}

export function Ribbon(props: { app: App }) {
  const app = props.app;
  const ws = wsOf(app);
  const defaults = createMemo(() => ribbonItems(app));
  const config = () => app.settings.store.appearance.ribbonCustomization;
  const items = createMemo(() => orderedRibbonItems(defaults(), config().order, (i) => i.id, config().hidden));
  const selected = createMemo(() => selectedView(app));
  let bar!: HTMLDivElement;
  let live!: HTMLDivElement;
  let focused: HTMLButtonElement | undefined;
  let customization: ReturnType<typeof import('./ribbonCustomize')['installRibbonCustomization']> | undefined;
  let loading: Promise<typeof customization> | undefined;
  let pendingOff = () => {};
  const load = () => loading ??= import('./ribbonCustomize').then((m) => bar.isConnected ? (customization = m.installRibbonCustomization(app, bar, defaults, live)) : undefined);
  onCleanup(() => { pendingOff(); customization?.dispose(); hideTooltip(); });

  const buttons = () => [...bar.querySelectorAll<HTMLButtonElement>('.ws-ribbon-btn')];
  const setStop = (target: HTMLButtonElement | undefined) => {
    for (const b of buttons()) b.tabIndex = b === target ? 0 : -1;
  };
  createEffect(() => {
    selected(); items(); config().showSidebarToggle;
    queueMicrotask(() => {
      if (!bar?.isConnected) return;
      const list = buttons();
      const active = document.activeElement as HTMLButtonElement;
      const target = list.includes(active) ? active : list.find((b) => b.getAttribute('aria-pressed') === 'true') ?? list[0];
      setStop(target);
      if (focused && !focused.isConnected && document.activeElement === document.body) target?.focus();
    });
  });
  createEffect(() => {
    items(); config().showSidebarToggle; app.settings.store.appearance.showRibbon;
    customization?.cancel();
  });

  const onKeyDown = (e: KeyboardEvent) => {
    delete bar.dataset.dragged;
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10') || (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key))) {
      e.preventDefault();
      e.stopPropagation();
      void load().then((c) => c?.key(e, list[i]));
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const next = e.key === 'ArrowDown' ? (i + 1) % list.length : e.key === 'ArrowUp' ? (i - 1 + list.length) % list.length : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    e.stopPropagation();
    hideTooltip();
    setStop(list[next]);
    list[next].focus();
    list[next].scrollIntoView({ block: 'nearest' });
  };

  // Buffer the first gesture while its module loads, including a quick release on touch devices.
  const onPointerDown = (e: PointerEvent) => {
    delete bar.dataset.dragged;
    const button = (e.target as Element).closest<HTMLButtonElement>('.ws-ribbon-items .ws-ribbon-btn');
    if (!button || e.button !== 0 || !e.isPrimary) return;
    customization?.cancel();
    pendingOff();
    button.setPointerCapture(e.pointerId);
    if (customization) return customization.drag(button, [e]);
    const zone = button.parentElement!;
    const events: Event[] = [e];
    const track = (event: Event) => {
      events.push(event);
      if (e.pointerType !== 'touch' && event instanceof PointerEvent && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) >= 5) bar.dataset.dragged = '';
      if (event.type === 'pointerup' || event.type === 'pointercancel') off();
    };
    const off = () => {
      for (const name of ['pointermove', 'pointerup', 'pointercancel'] as const) button.removeEventListener(name, track);
      window.removeEventListener('keydown', track, true);
      zone.removeEventListener('scroll', track);
    };
    pendingOff = off;
    for (const name of ['pointermove', 'pointerup', 'pointercancel'] as const) button.addEventListener(name, track);
    window.addEventListener('keydown', track, true);
    zone.addEventListener('scroll', track, { passive: true });
    void load().then((c) => { off(); c?.drag(button, events); }, off);
  };

  return (
    <div
      ref={bar}
      class="ws-ribbon"
      role="toolbar"
      aria-orientation="vertical"
      aria-label="Ribbon"
      data-tooltip-side="right"
      onPointerEnter={() => void load()}
      onPointerDown={onPointerDown}
      onDragStart={(e) => e.preventDefault()}
      {...{ 'oncapture:click': (e: MouseEvent) => { if ('dragged' in bar.dataset) { e.preventDefault(); e.stopPropagation(); hideTooltip(); } } }}
      onContextMenu={(e) => { e.preventDefault(); void load().then((c) => c?.menu(e.target as Element, { x: e.clientX, y: e.clientY })); }}
      onKeyDown={onKeyDown}
      onFocusIn={(e) => { if (e.target instanceof HTMLButtonElement) { focused = e.target; setStop(e.target); } void load(); }}
    >
      <div class="ws-ribbon-items">
        <For each={items()}>
          {(item) => {
            const command = () => item.pane ? viewCommand(app, item.pane.id) : item.id === 'graph' ? 'graph:open' : undefined;
            return <RibbonButton
              icon={item.icon}
              label={item.title}
              tip={withShortcut(app, item.title, command())}
              badge={item.pane?.badge?.()}
              selected={!!item.pane && selected() === item.pane.id}
              aria-pressed={item.pane ? selected() === item.pane.id : undefined}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              data-ribbon-item={item.id}
              data-view={item.pane?.id}
              data-ribbon={item.action?.id}
              data-command={command()}
              onClick={(e) => item.pane ? clickView(app, item.pane.id) : item.action ? item.action.onClick(e) : ws.openView('graph', { target: (app.platform.isApple ? e.metaKey : e.ctrlKey) ? 'tab' : undefined })}
            />;
          }}
        </For>
      </div>
      <div class="ws-ribbon-bottom">
        <Show when={config().showSidebarToggle}>
          <RibbonButton
            icon={ws.sidebars.left.open ? 'panel-left-close' : 'panel-left-open'}
            label="Toggle left sidebar"
            tip={withShortcut(app, ws.sidebars.left.open ? 'Collapse left sidebar' : 'Expand left sidebar', 'app:toggle-left-sidebar')}
            aria-expanded={ws.sidebars.left.open}
            data-ribbon-item="sidebar"
            data-command="app:toggle-left-sidebar"
            onClick={() => ws.toggleSidebar('left')}
          />
        </Show>
        <RibbonButton
          icon="settings"
          label="Manage"
          aria-haspopup="menu"
          data-ribbon-item="manage"
          data-testid="ribbon-manage"
          data-command="app:open-settings"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); void load().then((c) => c?.manage({ x: r.right + 4, y: r.top })); }}
        />
      </div>
      <div ref={live} class="ws-ribbon-announcement" role="status" aria-live="polite" aria-atomic="true" />
    </div>
  );
}
