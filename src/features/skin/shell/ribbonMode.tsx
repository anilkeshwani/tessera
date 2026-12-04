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
 * The vault's name and note count above the sidebar head, shown through `--vault-title-display`.
 * Any skin can run it, with the ribbon visible or hidden; a second call returns without mounting
 * a second title.
 */
export function installVaultTitle(app: App): () => void {
  let live = true;
  let title: HTMLElement | null = null;
  let owner = false;

  const noteCount = () => {
    let n = 0;
    for (const f of app.vault.files()) if (f.ext === 'md') n++;
    return n;
  };

  const mountTitle = () => {
    const inner = document.querySelector<HTMLElement>('.ws-sidebar.is-left .ws-sidebar-inner');
    const head = inner?.querySelector('.ws-sidebar-head');
    if (!inner || !head) return;
    const existing = inner.querySelector<HTMLElement>(':scope > .skin-vault-title');
    // Two callers can run this; after a shell remount whichever mounts first owns the title.
    if (existing && existing !== title) {
      owner = false;
      title = null;
      return;
    }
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
      owner = true;
    }
    title.querySelector('.skin-vault-name')!.textContent = app.vault.name;
    const n = noteCount();
    title.querySelector('.skin-vault-meta')!.textContent = `${n.toLocaleString()} ${n === 1 ? 'note' : 'notes'}`;
  };

  let timer = 0;
  const refresh = () => {
    cancelAnimationFrame(timer);
    timer = requestAnimationFrame(() => live && mountTitle());
  };
  // The desktop shell remounts when the window crosses the phone breakpoint; mount again then.
  const dispose = createRoot((d) => {
    createEffect(() => {
      wsOf(app)?.isMobile?.();
      refresh();
    });
    return d;
  });
  const offVault = (['loaded', 'create', 'delete', 'rename'] as const).map((e) => app.vault.on(e, refresh));
  mountTitle();

  return () => {
    live = false;
    cancelAnimationFrame(timer);
    offVault.forEach((off) => off());
    dispose();
    if (owner) title?.remove();
    title = null;
  };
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

  const unmountHost = () => {
    unrender?.();
    host?.remove();
    unrender = null;
    host = null;
  };

  const mount = () => {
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

  const stopTitle = installVaultTitle(app);

  return () => {
    live = false;
    dispose();
    stopTitle();
    unmountHost();
  };
}
