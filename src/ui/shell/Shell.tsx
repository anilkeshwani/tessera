import { createEffect, lazy, Match, onCleanup, onMount, Show, Suspense, Switch } from 'solid-js';
import type { App } from '@/core/app';
import { IconButton } from '../primitives/controls';
import { Ribbon, Sidebar, StatusBar } from './Chrome';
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

function DesktopShell(props: { app: App }) {
  const ws = wsOf(props.app);
  return (
    <div class="ws-root is-desktop" classList={{ 'left-collapsed': !ws.sidebars.left.open, 'right-collapsed': !ws.sidebars.right.open }}>
      <div class="ws-body">
        <Ribbon app={props.app} />
        <Sidebar app={props.app} side="left" />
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
        <Sidebar app={props.app} side="right" />
      </div>
      <StatusBar app={props.app} />
    </div>
  );
}
