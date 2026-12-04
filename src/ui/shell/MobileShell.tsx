import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App } from '@/core/app';
import { dirname } from '@/core/path';
import type { MenuItem } from '../api';
import { Icon } from '../Icon';
import { IconButton } from '../primitives/controls';
import { Sheet } from '../primitives/Menu';
import type { UiImpl } from '../primitives/ui';
import { EMPTY_VIEW, type LeafImpl } from '../workspace/workspace';
import { activePane, PaneHost, PaneTabs } from './Chrome';
import { leafMenu, wsOf } from './leafMenu';
import { ribbonActions } from './ribbonModel';
import { LeafView } from './LeafView';

const EDGE_SLOP = 10;

/** Phone layout: one tab full screen, sidebars as drawers, a bottom navigation bar. */
export default function MobileShell(props: { app: App }) {
  const app = props.app;
  const ws = wsOf(app);
  const leaf = () => ws.activeLeaf() as LeafImpl | null;
  const [sheet, setSheet] = createSignal<'tabs' | null>(null);
  const [keyboard, setKeyboard] = createSignal(0);
  const [editing, setEditing] = createSignal(false);
  let root!: HTMLDivElement;
  let leftEl!: HTMLElement;
  let rightEl!: HTMLElement;
  let backdrop!: HTMLDivElement;

  const tabCount = () => ws.leaves().filter((l) => l.viewState().type !== EMPTY_VIEW).length;
  const title = () => {
    const l = leaf();
    return l ? ws.leafTitle(l) : 'Tessera';
  };

  // Keyboard tracking: keep the toolbar slot just above the on-screen keyboard.
  onMount(() => {
    const vv = window.visualViewport;
    const update = () => {
      if (!vv) return;
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboard(inset > 120 ? inset : 0);
      root.style.setProperty('--keyboard-inset', `${inset > 120 ? inset : 0}px`);
    };
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    const onFocus = () => {
      const a = document.activeElement as HTMLElement | null;
      setEditing(!!a && !!a.closest('.ws-leaf-content') && (a.isContentEditable || a.tagName === 'TEXTAREA'));
    };
    document.addEventListener('focusin', onFocus);
    const onBlur = () => setTimeout(onFocus, 0);
    document.addEventListener('focusout', onBlur);
    update();
    onCleanup(() => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
    });
  });

  const showToolbar = () => editing() && ws.mobileToolbars().length > 0;

  // Drawer gestures. The drawer follows the finger with transforms only; the store learns the
  // final state when the finger lifts.
  onMount(() => {
    let startX = 0;
    let startY = 0;
    let tracking: 'left' | 'right' | null = null;
    let decided = false;
    let opening = true;
    let width = 0;
    let lastX = 0;
    let lastT = 0;
    let velocity = 0;

    const drawerEl = (side: 'left' | 'right') => (side === 'left' ? leftEl : rightEl);
    const scrollsX = (t: EventTarget | null) => {
      for (let n = t as HTMLElement | null; n && n !== root; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 2) {
          const ox = getComputedStyle(n).overflowX;
          if (ox === 'auto' || ox === 'scroll') return true;
        }
      }
      return false;
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || sheet()) return;
      const t = e.touches[0];
      startX = lastX = t.clientX;
      startY = t.clientY;
      lastT = e.timeStamp;
      velocity = 0;
      decided = false;
      tracking = null;
      const open = ws.mobileDrawer();
      if (open) {
        tracking = open;
        opening = false;
      } else if (!scrollsX(e.target) && !window.getSelection()?.toString()) {
        tracking = 'left';
        opening = true;
      }
    };

    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (!decided) {
        if (Math.abs(dx) < EDGE_SLOP && Math.abs(dy) < EDGE_SLOP) return;
        if (Math.abs(dy) > Math.abs(dx) * 0.8) {
          tracking = null;
          return;
        }
        decided = true;
        if (opening) {
          tracking = dx > 0 ? 'left' : 'right';
          if (ws.sidePanes(tracking).length === 0) {
            tracking = null;
            return;
          }
        }
        const el = drawerEl(tracking);
        width = el.offsetWidth;
        el.classList.add('is-dragging');
        backdrop.classList.add('is-dragging');
        el.style.visibility = 'visible';
      }
      if (e.cancelable) e.preventDefault();
      const dt = e.timeStamp - lastT || 16;
      velocity = (t.clientX - lastX) / dt;
      lastX = t.clientX;
      lastT = e.timeStamp;
      const sign = tracking === 'left' ? 1 : -1;
      // Offset is 0 when fully open and `width` when fully hidden.
      const shown = opening ? Math.min(width, Math.max(0, dx * sign)) : Math.min(width, Math.max(0, width + dx * sign));
      const el = drawerEl(tracking);
      el.style.transform = `translate3d(${sign * (shown - width)}px, 0, 0)`;
      backdrop.style.opacity = String((shown / width) * 0.5);
    };

    const onEnd = () => {
      if (!tracking || !decided) {
        tracking = null;
        return;
      }
      const side = tracking;
      tracking = null;
      const el = drawerEl(side);
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      const shown = width - Math.abs(m.m41);
      const sign = side === 'left' ? 1 : -1;
      const fling = velocity * sign;
      const open = fling > 0.35 ? true : fling < -0.35 ? false : shown > width / 2;
      el.classList.remove('is-dragging');
      backdrop.classList.remove('is-dragging');
      el.style.transform = '';
      el.style.visibility = '';
      backdrop.style.opacity = '';
      ws.setMobileDrawer(open ? side : null);
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd);
    root.addEventListener('touchcancel', onEnd);
    onCleanup(() => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', onEnd);
    });
  });

  // Phones have no ribbon or menu bar, so this menu carries the actions those hold on desktop. Features that are off drop out.
  const MENU_ACTIONS: [label: string, icon: string, command: string][] = [
    ['New note', 'square-pen', 'app:new-note'],
    ['Quick switcher', 'file-search', 'switcher:open'],
    ['Command palette', 'command', 'command-palette:open'],
    ["Open today's daily note", 'calendar', 'daily-notes:open-today'],
    ['Open random note', 'dices', 'random-note:open'],
    ['Graph view', 'waypoints', 'graph:open'],
    ['Record audio', 'mic', 'audio-recorder:start'],
    ['Stop recording', 'square', 'audio-recorder:stop'],
    ['Sync now', 'refresh-cw', 'sync:now'],
    ['Manage workspace layouts', 'layout-list', 'app:manage-workspaces'],
  ];
  const openMenu = () => {
    // The layouts command is hidden from the palette but explains how to turn Workspaces on, so it always shows.
    const runnable = new Set([...app.commands.available().map((c) => c.id), 'app:manage-workspaces']);
    const items: MenuItem[] = [
      ...MENU_ACTIONS.filter(([, , id]) => runnable.has(id)).map(([label, icon, id]): MenuItem => ({ label, icon, onClick: () => app.commands.execute(id) })),
      ...ribbonActions(app).map((r): MenuItem => ({ label: r.title, icon: r.icon, onClick: () => r.onClick(new MouseEvent('click')) })),
      { type: 'separator' },
      { label: 'Settings', icon: 'settings', onClick: () => app.ui.openSettings() },
      { label: 'Switch vault', icon: 'library', onClick: () => ws.onSwitchVault?.() },
    ];
    app.ui.menu(items, { x: 0, y: 0 });
  };

  const Drawer = (p: { side: 'left' | 'right'; ref: (el: HTMLElement) => void }) => {
    const pane = createMemo(() => activePane(app, p.side));
    return (
      <aside
        ref={p.ref}
        class={`mb-drawer is-${p.side}`}
        classList={{ 'is-open': ws.mobileDrawer() === p.side }}
        aria-hidden={ws.mobileDrawer() !== p.side}
        aria-label={p.side === 'left' ? 'Left sidebar' : 'Right sidebar'}
      >
        <div class="mb-drawer-head">
          <PaneTabs app={app} side={p.side} large />
        </div>
        <div class="mb-drawer-body">
          <Show when={pane()} keyed>{(pn) => <PaneHost pane={pn} />}</Show>
        </div>
        <Show when={p.side === 'left'}>
          <div class="mb-drawer-foot">
            <button type="button" class="mb-vault-btn" onClick={() => ws.onSwitchVault?.()}>
              <Icon name="library" size={18} />
              <span>{app.vault.name}</span>
              <Icon name="chevrons-up-down" size={16} class="mb-vault-chev" />
            </button>
            <IconButton icon="settings" label="Settings" size={20} onClick={() => app.ui.openSettings()} />
          </div>
        </Show>
      </aside>
    );
  };

  return (
    <div ref={root} class="ws-root is-mobile" classList={{ 'has-drawer': !!ws.mobileDrawer(), 'keyboard-open': keyboard() > 0, 'is-editing': editing(), 'hide-navbar': showToolbar() || keyboard() > 0 }}>
      <header class="mb-topbar">
        <IconButton icon="panel-left" label="Open left sidebar" size={20} onClick={() => ws.toggleSidebar('left')} data-testid="mobile-left" />
        <div class="mb-title" onClick={() => app.commands.execute('switcher:open')}>
          <span class="mb-title-text">{title()}</span>
          <Show when={leaf()?.viewState().file && dirname(leaf()!.viewState().file!)}>
            <span class="mb-title-folder">{dirname(leaf()!.viewState().file!)}</span>
          </Show>
        </div>
        <Show when={leaf()}>
          {(l) => <IconButton icon="ellipsis-vertical" label="More options" size={20} onClick={(e) => (app.ui as UiImpl).menu(leafMenu(app, l()), e, ws.leafTitle(l()))} />}
        </Show>
        <Show when={ws.sidePanes('right').length > 0}>
          <IconButton icon="panel-right" label="Open right sidebar" size={20} onClick={() => ws.toggleSidebar('right')} data-testid="mobile-right" />
        </Show>
      </header>

      <main class="mb-main">
        <Show when={leaf()} keyed>
          {(l) => (
            <div class="ws-leaf" data-leaf={l.id}>
              <LeafView app={app} leaf={l} />
            </div>
          )}
        </Show>
      </main>

      <nav class="mb-navbar" aria-label="Navigation">
        <IconButton icon="arrow-left" label="Back" size={22} disabled={!leaf()?.canGoBack()} onClick={() => leaf()?.goBack()} />
        <IconButton icon="arrow-right" label="Forward" size={22} disabled={!leaf()?.canGoForward()} onClick={() => leaf()?.goForward()} />
        <button type="button" class="mb-nav-plus" aria-label="Find or create a note" onClick={() => app.commands.execute('switcher:open')}>
          <Icon name="plus" size={24} />
        </button>
        <button type="button" class="mb-nav-tabs" aria-label={`${tabCount()} open tabs`} onClick={() => setSheet('tabs')}>
          <span>{tabCount() > 99 ? '99+' : tabCount()}</span>
        </button>
        <IconButton icon="menu" label="Menu" size={22} onClick={openMenu} />
      </nav>

      <div id="mobile-toolbar-slot" class="mb-toolbar" classList={{ 'is-visible': showToolbar() }}>
        <For each={ws.mobileToolbars()}>{(t) => <Dynamic component={t.component} />}</For>
      </div>

      <div ref={backdrop} class="mb-backdrop" classList={{ 'is-visible': !!ws.mobileDrawer() }} onClick={() => ws.setMobileDrawer(null)} />
      <Drawer side="left" ref={(el) => (leftEl = el)} />
      <Drawer side="right" ref={(el) => (rightEl = el)} />

      <Show when={sheet() === 'tabs'}>
        <TabSheet app={app} onClose={() => setSheet(null)} />
      </Show>
    </div>
  );
}

function TabSheet(props: { app: App; onClose: () => void }) {
  const ws = wsOf(props.app);
  const tabs = () => ws.leaves() as LeafImpl[];
  return (
    <Sheet onClose={props.onClose} title="Tabs" class="mb-tab-sheet">
      <div class="mb-tab-list">
        <For each={tabs()}>
          {(l) => (
            <div class="mb-tab-row" classList={{ 'is-active': l.active() }}>
              <button
                type="button"
                class="mb-tab-main"
                onClick={() => {
                  ws.setActiveLeaf(l);
                  props.onClose();
                }}
              >
                <Icon name={ws.leafIcon(l)} size={18} />
                <span class="mb-tab-text">
                  <span class="mb-tab-title">{ws.leafTitle(l)}</span>
                  <Show when={l.viewState().file && dirname(l.viewState().file!)}>
                    <span class="mb-tab-folder">{dirname(l.viewState().file!)}</span>
                  </Show>
                </span>
              </button>
              <IconButton icon="x" label="Close tab" size={18} onClick={() => ws.closeLeaf(l)} />
            </div>
          )}
        </For>
      </div>
      <div class="mb-tab-actions">
        <button
          type="button"
          class="btn btn-default"
          onClick={() => {
            ws.newTab();
            props.onClose();
          }}
        >
          <Icon name="plus" size={16} />
          New tab
        </button>
      </div>
    </Sheet>
  );
}
