import { createMemo, ErrorBoundary, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App } from '@/core/app';
import type { PaneDefinition } from '../api';
import { IconButton } from '../primitives/controls';
import { wsOf } from './leafMenu';

/** The pane shown in a sidebar: the stored choice when it still exists, else the first. */
export function activePane(app: App, side: 'left' | 'right'): PaneDefinition | null {
  const ws = wsOf(app);
  const panes = ws.sidePanes(side);
  return panes.find((p) => p.id === ws.sidebars[side].active) ?? panes[0] ?? null;
}

export function PaneHost(props: { pane: PaneDefinition }) {
  return (
    <ErrorBoundary fallback={(err) => <div class="ws-view-error"><p>{props.pane.title} failed: {String((err as Error)?.message ?? err)}</p></div>}>
      <Dynamic component={props.pane.component} />
    </ErrorBoundary>
  );
}

/** Icon tab strip that switches between the panes registered for one side. */
export function PaneTabs(props: { app: App; side: 'left' | 'right'; large?: boolean }) {
  const ws = wsOf(props.app);
  const current = createMemo(() => activePane(props.app, props.side));
  return (
    <Show when={ws.sidePanes(props.side).length > 1} fallback={<span class="ws-pane-title">{current()?.title}</span>}>
    <div class="ws-pane-tabs" role="tablist">
      <For each={ws.sidePanes(props.side)}>
        {(p) => (
          <IconButton
            icon={p.icon}
            label={p.title}
            size={props.large ? 20 : 16}
            active={current()?.id === p.id}
            role="tab"
            aria-selected={current()?.id === p.id}
            data-pane={p.id}
            onClick={() => ws.setSidebarPane(props.side, p.id)}
          />
        )}
      </For>
    </div>
    </Show>
  );
}

export function Sidebar(props: { app: App; side: 'left' | 'right' }) {
  const ws = wsOf(props.app);
  const state = () => ws.sidebars[props.side];
  const pane = createMemo(() => activePane(props.app, props.side));
  let el!: HTMLElement;

  const onResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startW = state().width;
    let w = startW;
    let raf = 0;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('is-resizing-col');
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      w = Math.max(180, Math.min(640, startW + (props.side === 'left' ? dx : -dx)));
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        el.style.width = `${w}px`;
      });
    };
    const up = () => {
      cancelAnimationFrame(raf);
      document.body.classList.remove('is-resizing-col');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      ws.setSidebarWidth(props.side, w);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };

  return (
    <aside
      ref={el}
      class={`ws-sidebar is-${props.side}`}
      classList={{ 'is-collapsed': !state().open }}
      style={{ width: state().open ? `${state().width}px` : '0px' }}
      aria-label={props.side === 'left' ? 'Left sidebar' : 'Right sidebar'}
      aria-hidden={!state().open}
    >
      <div class="ws-sidebar-inner" style={{ width: `${state().width}px` }}>
        <div class="ws-sidebar-head">
          <PaneTabs app={props.app} side={props.side} />
          <div class="ws-sidebar-head-fill" />
          <IconButton
            class="ws-sidebar-collapse"
            icon={props.side === 'left' ? 'panel-left-close' : 'panel-right-close'}
            label="Collapse sidebar"
            onClick={() => ws.toggleSidebar(props.side, false)}
          />
        </div>
        <div class="ws-sidebar-body">
          <Show when={pane()} keyed fallback={<div class="ws-sidebar-empty">Nothing to show here yet.</div>}>
            {(p) => <PaneHost pane={p} />}
          </Show>
        </div>
      </div>
      <div class="ws-sidebar-resizer" onPointerDown={onResize} role="separator" aria-orientation="vertical" />
    </aside>
  );
}

export function Ribbon(props: { app: App }) {
  const ws = wsOf(props.app);
  const actions = createMemo(() => [...ws.ribbonList()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)));
  return (
    <nav class="ws-ribbon" aria-label="Ribbon">
      <div class="ws-ribbon-top">
        <IconButton
          icon={ws.sidebars.left.open ? 'panel-left-close' : 'panel-left-open'}
          label="Toggle left sidebar"
          onClick={() => ws.toggleSidebar('left')}
        />
      </div>
      <div class="ws-ribbon-actions">
        <For each={actions()}>{(a) => <IconButton icon={a.icon} label={a.title} tooltip onClick={(e) => a.onClick(e)} data-ribbon={a.id} />}</For>
      </div>
      <div class="ws-ribbon-bottom">
        <IconButton icon="library" label="Switch vault" onClick={() => ws.onSwitchVault?.()} />
        <IconButton icon="settings" label="Settings" onClick={() => props.app.ui.openSettings()} data-testid="open-settings" />
      </div>
    </nav>
  );
}

export function StatusBar(props: { app: App }) {
  const ws = wsOf(props.app);
  const items = createMemo(() => [...ws.statusList()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)));
  return (
    <footer class="ws-status">
      <For each={items()}>
        {(it) => (
          <div class="ws-status-item" data-item={it.id}>
            <ErrorBoundary fallback={null}>
              <Dynamic component={it.component} />
            </ErrorBoundary>
          </div>
        )}
      </For>
    </footer>
  );
}
