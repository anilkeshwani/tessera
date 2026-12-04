import { createEffect, createMemo, createSignal, ErrorBoundary, For, onCleanup, Show, untrack } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App } from '@/core/app';
import type { PaneDefinition } from '../api';
import { Icon } from '../Icon';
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

/** Icon tab strip that switches between the panes registered for one side; panes that do not fit move into a "more" menu. */
export function PaneTabs(props: { app: App; side: 'left' | 'right'; large?: boolean }) {
  const ws = wsOf(props.app);
  const current = createMemo(() => activePane(props.app, props.side));
  const panes = () => ws.sidePanes(props.side);
  const [fit, setFit] = createSignal(Infinity);
  let strip: HTMLDivElement | undefined;
  // Width of each pane's tab from the last time every tab was drawn, so tabs of different widths
  // (labels in the ribbon-hidden mode bar) are counted one by one.
  const widths = new Map<string, number>();
  // Tabs that fit in the head next to its other children, one slot kept for the menu button when some do not.
  const measure = () => {
    const head = strip?.parentElement;
    const btn = strip?.querySelector('.icon-btn');
    if (!head || !strip || !btn) return;
    const cs = getComputedStyle(head);
    const gap = parseFloat(cs.columnGap) || 0;
    let room = head.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - gap;
    for (const c of head.children) if (c !== strip && !c.classList.contains('ws-sidebar-head-fill')) room -= c.getBoundingClientRect().width + gap;
    const inner = parseFloat(getComputedStyle(strip).columnGap) || 0;
    let fallback = 0;
    const drawnAll = untrack(fit) === Infinity;
    for (const t of strip.querySelectorAll<HTMLElement>('.icon-btn[data-pane]')) {
      const w = t.getBoundingClientRect().width;
      if (drawnAll || !widths.has(t.dataset.pane!)) widths.set(t.dataset.pane!, w);
      fallback = Math.max(fallback, w);
    }
    const more = strip.querySelector<HTMLElement>('.ws-pane-more')?.getBoundingClientRect().width ?? (parseFloat(getComputedStyle(btn).minWidth) || 36);
    const list = panes().map((p) => (widths.get(p.id) ?? fallback) + inner);
    const total = list.reduce((x, y) => x + y, 0) - inner;
    if (total <= room + 2) return setFit(Infinity);
    let used = more;
    let n = 0;
    for (const w of list) {
      if (used + w > room + 2) break;
      used += w;
      n++;
    }
    setFit(Math.max(1, n));
  };
  const attach = (el: HTMLDivElement) => {
    strip = el;
    const ro = new ResizeObserver(measure);
    queueMicrotask(() => el.parentElement && ro.observe(el.parentElement));
    // A new skin or theme changes tab widths without resizing the head: draw every tab again and re-measure.
    const redraw = () => {
      widths.clear();
      setFit(Infinity);
      queueMicrotask(measure);
    };
    const mo = new MutationObserver(redraw);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const theme = document.getElementById('tessera-theme');
    if (theme) mo.observe(theme, { childList: true, characterData: true, subtree: true });
    window.addEventListener('tessera:layout-change', redraw);
    onCleanup(() => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('tessera:layout-change', redraw);
    });
  };
  // A changed pane count shows every icon again, then re-measures.
  createEffect(() => {
    panes().length;
    widths.clear();
    setFit(Infinity);
    queueMicrotask(measure);
  });
  const shown = createMemo(() => {
    const all = panes();
    const n = fit();
    if (n >= all.length) return all;
    const head = all.slice(0, n);
    const a = current();
    if (a && !head.includes(a)) head[n - 1] = a;
    return head;
  });
  const openMore = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const rest = panes().filter((p) => !shown().includes(p));
    props.app.ui.menu(rest.map((p) => ({ label: p.title, icon: p.icon, onClick: () => ws.setSidebarPane(props.side, p.id) })), { x: r.left, y: r.bottom + 4 });
  };
  return (
    <Show when={panes().length > 1} fallback={<span class="ws-pane-title">{current()?.title}</span>}>
    <div class="ws-pane-tabs" role="tablist" ref={attach}>
      <For each={shown()}>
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
      <Show when={shown().length < panes().length}>
        <IconButton class="ws-pane-more" icon="chevron-down" label="More panes" size={props.large ? 20 : 16} aria-haspopup="menu" onClick={openMore} />
      </Show>
    </div>
    </Show>
  );
}

export function Sidebar(props: { app: App; side: 'left' | 'right' }) {
  const ws = wsOf(props.app);
  const state = () => ws.sidebars[props.side];
  const pane = createMemo(() => activePane(props.app, props.side));
  let el!: HTMLElement;
  let inner!: HTMLDivElement;

  const onResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startW = state().width;
    let w = startW;
    let raf = 0;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('is-resizing-col');
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      w = Math.max(180, Math.min(640, startW + (props.side === 'left' ? dx : -dx)));
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        el.style.width = `${w}px`;
        inner.style.setProperty('--sb-w', `${w}px`);
      });
    };
    const up = () => {
      cancelAnimationFrame(raf);
      handle.classList.remove('is-dragging');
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
      <div ref={inner} class="ws-sidebar-inner" style={{ '--sb-w': `${state().width}px` }}>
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
          <Show
            when={pane()}
            keyed
            fallback={
              <div class="ws-sidebar-empty">
                <Icon name={props.side === 'left' ? 'panel-left' : 'panel-right'} size={20} />
                <div class="ws-sidebar-empty-title">No panes here</div>
                <div class="ws-sidebar-empty-text">Panes that features add to this side appear here.</div>
              </div>
            }
          >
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
    <nav class="ws-ribbon" aria-label="Ribbon" data-tooltip-side="right">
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
