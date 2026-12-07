import { createEffect, createRoot } from 'solid-js';
import type { App } from '@/core/app';
import { extname } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { wsOf } from '@/ui/shell/leafMenu';

export function installVaultTitle(app: App): () => void {
  const isNote = (f: VaultEntry) => f.ext === 'md';
  let count = 0;
  let frame = 0;
  let meta: Element | null = null;
  const refresh = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      meta = document.querySelector('.ws-sidebar.is-left .skin-vault-meta');
      if (meta) meta.textContent = `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'}`;
    });
  };
  const recount = () => {
    count = 0;
    for (const f of app.vault.all()) if (isNote(f)) count++;
    refresh();
  };
  const change = (delta: number) => {
    if (!delta) return;
    count += delta;
    refresh();
  };
  const dispose = createRoot((stop) => {
    createEffect(() => {
      wsOf(app)?.isMobile?.();
      refresh();
    });
    return stop;
  });
  const offs = [
    app.vault.on('loaded', recount),
    app.vault.on('create', (f) => change(Number(isNote(f)))),
    app.vault.on('delete', (f) => change(-Number(isNote(f)))),
    app.vault.on('rename', (f, old) => change(Number(isNote(f)) - Number(!f.isFolder && extname(old) === 'md'))),
  ];
  recount();
  return () => {
    dispose();
    cancelAnimationFrame(frame);
    offs.forEach((off) => off());
    if (meta) meta.textContent = '';
  };
}
