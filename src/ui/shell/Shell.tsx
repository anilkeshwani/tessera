import { createEffect, ErrorBoundary, For, lazy, Match, onCleanup, onMount, Show, Suspense, Switch } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App } from '@/core/app';
import { IconButton } from '../primitives/controls';
import { Sidebar, StatusBar } from './Chrome';
import { Ribbon } from './Ribbon';
import { LayoutView } from './Layout';
import { startAndroidBack } from './androidBack';
import { wsOf } from './leafMenu';

const MobileShell = lazy(() => import('./MobileShell'));

/** Root of an open vault. Switches between the desktop and phone layouts. */
export function Shell(props: { app: App }) {
  const ws = wsOf(props.app);
  onMount(() => document.body.classList.add('has-vault'));
  onCleanup(startAndroidBack(props.app));
  // Body carries is-mobile so portaled modals, sheets and menus can match it too.
  createEffect(() => document.body.classList.toggle('is-mobile', ws.isMobile()));
  onCleanup(() => document.body.classList.remove('is-mobile'));
  return (
    <Switch>
      <Match when={ws.isMobile()}>
        <Suspense>
          <MobileShell app={props.app} />
        </Suspense>
      </Match>
      <Match when={!ws.isMobile()}>
        <DesktopShell app={props.app} />
      </Match>
    </Switch>
  );
}

type Side = 'left' | 'right';

/** Window widths below which each sidebar folds away on its own. */
const COLLAPSE_BELOW: Record<Side, number> = { right: 1100, left: 760 };
const AUTO_KEY = 'auto-collapsed-sidebars';

/**
 * Folds sidebars away when the window gets narrow and brings back the ones it folded when it gets
 * wide again. It acts only when the width crosses a threshold, so a sidebar the user reopens while
 * the window is narrow stays open. The folded set is saved, so a restart while narrow still
 * restores the user's layout later.
 */
function responsiveSidebars(app: App, root: HTMLElement): () => void {
  const ws = wsOf(app);
  const auto = { left: false, right: false, ...app.settings.data<Partial<Record<Side, boolean>>>(AUTO_KEY, {}) };
  let width = -1;
  const save = () => app.settings.setData(AUTO_KEY, { ...auto });
  const narrow = (side: Side, w: number) => w >= 0 && w < COLLAPSE_BELOW[side];

  const update = (w: number) => {
    const prev = width;
    width = w;
    let changed = false;
    for (const side of ['right', 'left'] as const) {
      const now = narrow(side, w);
      if (now === narrow(side, prev) && prev >= 0) continue;
      // A pane whose work goes on or waits for the user stays in view.
      if (now && ws.sidebars[side].open && !ws.shownPane(side)?.status?.()) {
        auto[side] = true;
        ws.toggleSidebar(side, false);
        changed = true;
      } else if (!now && auto[side]) {
        auto[side] = false;
        if (!ws.sidebars[side].open) ws.toggleSidebar(side, true);
        changed = true;
      }
    }
    if (changed) save();
  };

  // A sidebar the user opens by hand is theirs again.
  createEffect(() => {
    for (const side of ['left', 'right'] as const) {
      if (ws.sidebars[side].open && auto[side] && narrow(side, width)) {
        auto[side] = false;
        save();
      }
    }
  });

  // Saved layouts are applied after the shell mounts, so nothing changes until the restore is done.
  let ready = (ws as unknown as { restored?: boolean }).restored === true;
  let measured = -1;
  const ro = new ResizeObserver((entries) => {
    measured = Math.round(entries[entries.length - 1].contentRect.width);
    if (measured > 0) ws.setWindowWidth(measured);
    if (!ready || measured <= 0) return;
    if (width < 0 || narrow('left', measured) !== narrow('left', width) || narrow('right', measured) !== narrow('right', width)) update(measured);
  });
  ro.observe(root);

  let po: PerformanceObserver | undefined;
  if (!ready && typeof PerformanceObserver !== 'undefined') {
    po = new PerformanceObserver((list) => {
      if (!list.getEntriesByName('tessera:restored').length) return;
      ready = true;
      po?.disconnect();
      if (measured > 0) update(measured);
    });
    po.observe({ type: 'mark' });
  } else ready = true;
  return () => {
    ro.disconnect();
    po?.disconnect();
  };
}

function DesktopShell(props: { app: App }) {
  const ws = wsOf(props.app);
  let root!: HTMLDivElement;
  onMount(() => onCleanup(responsiveSidebars(props.app, root)));
  return (
    <div ref={root} class="ws-root is-desktop" classList={{ 'left-collapsed': !ws.sidebars.left.open, 'right-collapsed': !ws.sidebars.right.open }}>
      <div class="ws-body">
        <Ribbon app={props.app} />
        <Sidebar app={props.app} side="left" />
        <div class="ws-center">
          <main class="ws-main">
            <LayoutView app={props.app} node={ws.layout.root} topLeft={!ws.sidebars.left.open}
              topRight={!ws.sidebars.right.open && ws.sidePanes('right').length > 0}
            />
            {/* Visible only when the ribbon's own toggle is unavailable (hidden ribbon). */}
            <Show when={!ws.sidebars.left.open}>
              <IconButton class="ws-left-toggle" icon="panel-left-open" label="Open left sidebar" onClick={() => ws.toggleSidebar('left', true)} />
            </Show>
            <Show when={!ws.sidebars.right.open && ws.sidePanes('right').length}>
              <IconButton class="ws-right-toggle" icon="panel-right-open" label="Open right sidebar" onClick={() => ws.toggleSidebar('right', true)} />
            </Show>
          </main>
          <For each={ws.bottomPanelList()}>
            {(p) => (
              <ErrorBoundary fallback={null}>
                <Dynamic component={p.component} />
              </ErrorBoundary>
            )}
          </For>
        </div>
        <Sidebar app={props.app} side="right" />
      </div>
      <StatusBar app={props.app} />
    </div>
  );
}
