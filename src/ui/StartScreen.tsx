import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { readLastBuiltinTheme } from '@/core/skin/bootCache';
import type { VaultHost, VaultInfo } from '@/platform/vaults';
import { canOpenRemoteVault, openRemoteVaultDialog } from '@/features/remote/openRemoteVault';
import { MENU_COMMANDS } from '@/platform/menuCommands';
import { Button, IconButton } from './primitives/controls';
import type { UiImpl } from './primitives/ui';
import { TesseraMark } from './shell/Mark';
import '@/features/skin/shell/startTitlePage.css';
import '@/features/skin/shell/startMosaic.css';
import '@/features/skin/shell/startConsole.css';

/** Page time of the first start screen, for the readout of the console layout (see `startScreenSkin.ts`). */
let launchAt: number | undefined;

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

function ago(ms: number): string {
  if (!ms) return 'Never opened';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'Opened just now';
  const [n, unit]: [number, Intl.RelativeTimeFormatUnit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 86400 * 30 ? [s / 86400, 'day'] : [s / (86400 * 30), 'month'];
  if (s >= 86400 * 365) return `Opened ${new Date(ms).toLocaleDateString()}`;
  return `Opened ${RELATIVE.format(-Math.round(n), unit)}`;
}

/** Focuses `el` once it is in the document; a ref callback runs before the element is inserted. */
function focusWhenAttached(el: HTMLElement, tries = 10): void {
  requestAnimationFrame(() => {
    if (el.isConnected) el.focus({ preventScroll: true });
    else if (tries > 0) focusWhenAttached(el, tries - 1);
  });
}

/** Vault picker shown at launch when no vault opens automatically, and by "Switch vault". */
export function StartScreen(props: { host: VaultHost; ui: UiImpl; onOpen: (id: string) => void; busy: string | null }) {
  const [vaults, { refetch }] = createResource(async () => {
    try {
      return (await props.host.list()).sort((a, b) => b.lastOpened - a.lastOpened);
    } catch (err) {
      props.ui.notice(`Could not list vaults: ${(err as Error).message}`, { kind: 'error' });
      return [] as VaultInfo[];
    }
  });
  const [working, setWorking] = createSignal(false);
  const disabled = () => working() || !!props.busy;
  const opening = () => vaults()?.find((v) => v.id === props.busy)?.name;
  let panel!: HTMLDivElement;
  launchAt ??= performance.now();

  onMount(() => {
    if (window.tesseraNative?.setWindowAppearance) {
      const id = document.documentElement.hasAttribute('data-theme-mosaic') ? 'mosaic' : readLastBuiltinTheme(() => true) ?? 'vanilla';
      void window.tesseraNative.setWindowAppearance(id, 'system', false).catch(console.error);
    }
    let disposed = false;
    let stopSkin: (() => void) | undefined;
    // The skin layouts add their own markup, so their code loads only when `<html>` names one.
    // `data-layout-start-screen` is absent at the default, and the module checks the value itself.
    let skinRequested = false;
    const loadSkin = () => {
      if (skinRequested || !document.documentElement.dataset.layoutStartScreen) return;
      skinRequested = true;
      void import('@/features/skin/shell/startScreenSkin')
        .then((m) => {
          if (disposed) return;
          stopSkin = m.mountStartScreenSkin(panel, {
            launchAt: launchAt!,
            vaultCount: () => vaults()?.length,
            blocked: () => disabled() || props.ui.hasModal(),
            open: canPick() ? openFolder : undefined,
            create: () => void create(),
          });
        })
        .catch((err) => {
          console.error('start screen layout failed to load', err);
          panel.dataset.skinReady = '';
        });
    };
    loadSkin();
    window.addEventListener('tessera:layout-change', loadSkin);
    // The built-in theme of the last session, so colors and fonts match the layout. Loads after first paint.
    let cancelTheme: (() => void) | undefined;
    if (!document.documentElement.hasAttribute('data-theme-mosaic')) {
      void import('@/features/customize/themes/startTheme')
        .then((m) => { if (!disposed) cancelTheme = m.applyStartScreenTheme(); })
        .catch((err) => console.error('start screen theme failed to load', err));
    }
    onCleanup(() => {
      disposed = true;
      window.removeEventListener('tessera:layout-change', loadSkin);
      stopSkin?.();
      cancelTheme?.();
    });
  });

  // Focus the most recent vault so Enter reopens it; without one, the primary action.
  createEffect(
    on(
      () => vaults.loading,
      (loading) => {
        if (!loading && !vaults()?.length) panel.querySelector<HTMLElement>('.start-primary')?.focus({ preventScroll: true });
      },
    ),
  );

  const run = async (fn: () => Promise<VaultInfo | null>) => {
    if (disabled()) return;
    setWorking(true);
    try {
      const v = await fn();
      if (v) props.onOpen(v.id);
      else await refetch();
    } catch (err) {
      props.ui.notice((err as Error).message, { kind: 'error' });
    } finally {
      setWorking(false);
    }
  };

  const create = async () => {
    if (props.ui.hasModal()) return;
    await run(async () => {
      const name = await props.ui.prompt({ title: 'New vault', placeholder: 'Vault name', confirmLabel: 'Create' });
      return name?.trim() && !props.busy ? props.host.create(name.trim()) : null;
    });
  };

  // A dialog outside this screen removed a vault.
  window.addEventListener('tessera:vaults-changed', refetch);
  onCleanup(() => window.removeEventListener('tessera:vaults-changed', refetch));

  const remove = async (v: VaultInfo) => {
    await props.host.remove(v.id, false);
    await refetch();
  };

  const vaultMenu = (v: VaultInfo, e: MouseEvent | { x: number; y: number }) => {
    if (e instanceof MouseEvent) e.stopPropagation();
    props.ui.menu(
      [
        { label: 'Open', icon: 'folder-open', onClick: () => props.onOpen(v.id) },
        { type: 'separator' },
        { label: 'Remove from list', icon: 'x', onClick: () => void remove(v) },
        // The files of a remote vault stay on the server; Tessera never deletes them.
        ...(v.remote
          ? []
          : [{
              label: 'Delete vault...',
              icon: 'trash-2',
              danger: true,
              onClick: async () => {
                const ok = await props.ui.confirm({ title: `Delete "${v.name}"?`, message: 'Every note in this vault will be erased. This cannot be undone.', confirmLabel: 'Delete vault', danger: true });
                if (!ok) return;
                await props.host.remove(v.id, true);
                await refetch();
              },
            }]),
      ],
      e,
    );
  };

  const onRowKey = (v: VaultInfo, e: KeyboardEvent) => {
    const row = e.currentTarget as HTMLElement;
    if (e.target !== row) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!disabled()) props.onOpen(v.id);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      ((e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null)?.focus();
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = row.getBoundingClientRect();
      vaultMenu(v, { x: r.left + 48, y: r.bottom - 8 });
    }
  };

  const canPick = () => !!props.host.pickFolder;
  const openFolder = () => void run(() => props.host.pickFolder!());
  const demo = () => void run(() => props.host.createDemo());
  const canRemote = () => canOpenRemoteVault(props.host);
  const openRemote = () => {
    if (disabled() || props.ui.hasModal()) return;
    openRemoteVaultDialog(props.ui, props.host, (v) => props.onOpen(v.id));
  };
  // Menu commands reach a vault through its command bridge, which does not exist yet here.
  onMount(() => {
    const off = window.tesseraNative?.onCommand?.((id) => {
      if (id === MENU_COMMANDS.openRemoteVault && canRemote()) openRemote();
    });
    if (off) onCleanup(off);
  });

  return (
    <div class="start" aria-busy={!!props.busy}>
      <div class="start-panel" ref={panel}>
        <header class="start-brand">
          <TesseraMark size={56} />
          <h1 class="start-title">Tessera</h1>
          <p class="start-sub">Your notes stay plain Markdown files in a folder you choose.</p>
        </header>

        <section class="start-actions" aria-label="Get started">
          <Show
            when={canPick()}
            fallback={
              <Button variant="primary" class="start-primary" icon="plus" disabled={disabled()} onClick={() => void create()} data-start-key="N">
                <span class="start-action-label">Create new vault</span>
              </Button>
            }
          >
            <Button variant="primary" class="start-primary" icon="folder-open" disabled={disabled()} onClick={openFolder} data-start-key="O">
              <span class="start-action-label">Open folder as vault</span>
            </Button>
          </Show>
          <div class="start-secondary">
            <Show when={canPick()}>
              <Button class="start-secondary-btn" icon="plus" disabled={disabled()} onClick={() => void create()} data-start-key="N">
                <span class="start-action-label">Create new vault</span>
              </Button>
            </Show>
            <Show when={canRemote()}>
              <Button class="start-secondary-btn" icon="globe" disabled={disabled()} onClick={openRemote} data-testid="open-remote-vault">
                <span class="start-action-label">Open remote vault...</span>
              </Button>
            </Show>
            <Button class="start-secondary-btn" icon="sparkles" disabled={disabled()} onClick={demo} data-testid="create-demo">
              <span class="start-action-label">Open demo vault</span>
            </Button>
          </div>
        </section>

        <Show when={vaults()?.length} fallback={
          <Show when={!vaults.loading}>
            <section class="start-empty" aria-labelledby="start-empty-title">
              <TesseraMark class="start-empty-mark" />
              <h2 id="start-empty-title" class="start-recent-title">Your vaults</h2>
              <p>Choose Create new vault to start writing or open the demo vault to explore.</p>
            </section>
          </Show>
        }>
          <section class="start-recent" aria-labelledby="start-recent-title">
            <div class="start-recent-head">
              <h2 class="start-recent-title" id="start-recent-title"><span class="start-recent-prefix">Recent </span>vaults</h2>
            </div>
            <div class="start-list" role="group" aria-label="Recent vaults">
              <For each={vaults()}>
                {(v, i) => (
                  <div
                    ref={(el) => i() === 0 && focusWhenAttached(el)}
                    class="start-vault"
                    classList={{ 'is-busy': props.busy === v.id }}
                    role="button"
                    tabIndex={0}
                    aria-label={`Open ${v.name}`}
                    data-vault={v.id}
                    onClick={() => !disabled() && props.onOpen(v.id)}
                    onKeyDown={(e) => onRowKey(v, e)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      vaultMenu(v, e);
                    }}
                  >
                    <span class="start-vault-tile">{v.name.slice(0, 1).toUpperCase()}</span>
                    <span class="start-vault-text">
                      <span class="start-vault-name">{v.name}</span>
                      <span class="start-vault-meta" classList={{ 'is-path': v.locationIsPath }} title={v.location}>
                        <Show when={v.remote}><span class="start-vault-remote">Remote</span></Show>
                        {v.location}
                      </span>
                    </span>
                    <Show when={props.busy === v.id} fallback={<span class="start-vault-when">{ago(v.lastOpened)}</span>}>
                      <span class="start-vault-when is-opening" role="status">Opening…</span>
                    </Show>
                    <IconButton class="start-vault-remove" icon="x" size={14} label={`Remove ${v.name} from the list`} disabled={disabled()} onClick={(e) => { e.stopPropagation(); void remove(v); }} />
                    <Show when={props.busy === v.id}>
                      <span class="start-vault-progress" aria-hidden="true" />
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>
        <p class="start-status" role="status" aria-live="polite">
          <Show when={opening()}>Opening {opening()}…</Show>
        </p>
      </div>
    </div>
  );
}
