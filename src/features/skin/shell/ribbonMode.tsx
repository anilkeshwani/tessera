import { createEffect, createRoot } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { IconButton } from '@/ui/primitives/controls';
import { wsOf } from '@/ui/shell/leafMenu';

/**
 * Ribbon actions as menu items, in ribbon order, followed by the ribbon's fixed bottom buttons.
 * `at` is where a ribbon button would have been clicked; some actions read modifier keys from it.
 */
export function ribbonMenuItems(app: App, at: { x: number; y: number }): MenuItem[] {
  const ws = wsOf(app);
  const actions = [...ws.ribbonList()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  const click = () => new MouseEvent('click', { clientX: at.x, clientY: at.y });
  return [
    ...actions.map((a): MenuItem => ({ label: a.title, icon: a.icon, onClick: () => a.onClick(click()) })),
    { type: 'separator' },
    { label: 'Switch vault', icon: 'library', onClick: () => ws.onSwitchVault?.() },
    { label: 'Settings', icon: 'settings', onClick: () => app.ui.openSettings() },
  ];
}

/**
 * `ribbon: hidden`. The stylesheet hides the ribbon and sets the left sidebar's pane tabs as a
 * labeled mode bar; this adds the overflow button that carries the ribbon's other actions. The
 * collapsed sidebar reopens from the toggle the shell already shows when the ribbon is hidden.
 */
export function installRibbonMode(app: App): () => void {
  const ws = wsOf(app);
  let host: HTMLElement | null = null;
  let unrender: (() => void) | null = null;
  let live = true;
  let title: HTMLElement | null = null;

  const noteCount = () => {
    let n = 0;
    for (const f of app.vault.files()) if (f.ext === 'md') n++;
    return n;
  };

  // The vault's name and note count above the sidebar head. A theme shows it through --vault-title-display.
  const mountTitle = () => {
    const inner = document.querySelector<HTMLElement>('.ws-sidebar.is-left .ws-sidebar-inner');
    const head = inner?.querySelector('.ws-sidebar-head');
    if (!inner || !head) return;
    if (!title?.isConnected) {
      title?.remove();
      title = document.createElement('div');
      title.className = 'skin-vault-title';
      const name = document.createElement('div');
      name.className = 'skin-vault-name';
      const meta = document.createElement('div');
      meta.className = 'skin-vault-meta';
      title.append(name, meta);
      inner.insertBefore(title, head);
    }
    title.querySelector('.skin-vault-name')!.textContent = app.vault.name;
    const n = noteCount();
    title.querySelector('.skin-vault-meta')!.textContent = `${n.toLocaleString()} ${n === 1 ? 'note' : 'notes'}`;
  };

  const unmountHost = () => {
    unrender?.();
    host?.remove();
    unrender = null;
    host = null;
  };

  const unmount = () => {
    title?.remove();
    title = null;
    unmountHost();
  };

  const mount = () => {
    mountTitle();
    const head = document.querySelector<HTMLElement>('.ws-sidebar.is-left .ws-sidebar-head');
    if (!head || (host?.isConnected && head.contains(host))) return;
    unmountHost();
    host = document.createElement('div');
    host.className = 'skin-mode-more';
    // Before the collapse button, so the head reads: modes, overflow, collapse.
    head.insertBefore(host, head.querySelector('.ws-sidebar-collapse'));
    unrender = render(
      () => (
        <IconButton
          icon="more-horizontal"
          label="More actions"
          aria-haspopup="menu"
          data-testid="ribbon-overflow"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            app.ui.menu(ribbonMenuItems(app, { x: r.left, y: r.bottom }), { x: r.left, y: r.bottom + 4 });
          }}
        />
      ),
      host,
    );
  };

  // The desktop shell remounts when the window crosses the phone breakpoint; mount again then.
  const dispose = createRoot((d) => {
    createEffect(() => {
      ws.isMobile();
      requestAnimationFrame(() => live && mount());
    });
    return d;
  });

  let titleTimer = 0;
  const refreshTitle = () => {
    cancelAnimationFrame(titleTimer);
    titleTimer = requestAnimationFrame(() => live && mountTitle());
  };
  const offVault = (['loaded', 'create', 'delete', 'rename'] as const).map((e) => app.vault.on(e, refreshTitle));

  return () => {
    live = false;
    cancelAnimationFrame(titleTimer);
    offVault.forEach((off) => off());
    dispose();
    unmount();
  };
}
