import { createEffect, createRoot } from 'solid-js';
import type { App } from '@/core/app';
import { wsOf } from '@/ui/shell/leafMenu';

/**
 * The vault's name and note count above the sidebar head, shown through `--vault-title-display`.
 * Any skin can run it; a second call returns without mounting a second title.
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
