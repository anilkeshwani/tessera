import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { layoutValue, watchLayout } from '@/core/skin/layout';
import { isEditableElement } from '@/core/keybindings/context';
import { platform } from '@/platform/platform';
import type { VaultHost, VaultInfo } from '@/platform/vaults';
import { Icon } from './Icon';
import { Button, IconButton } from './primitives/controls';
import type { UiImpl } from './primitives/ui';
import { TesseraMark } from './shell/Mark';

declare const __APP_VERSION__: string | undefined;

/**
 * Time from page load to the first start screen, kept for the readout of the console layout. A start
 * screen that first appears long after launch (the user opened a vault, then switched) has no
 * launch figure to show.
 */
let launchMs: number | null | undefined;
const LAUNCH_WINDOW_MS = 15_000;

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

function ago(ms: number): string {
  if (!ms) return 'Never opened';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'Opened just now';
  const [n, unit]: [number, Intl.RelativeTimeFormatUnit] = s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 86400 * 30 ? [s / 86400, 'day'] : [s / (86400 * 30), 'month'];
  if (s >= 86400 * 365) return `Opened ${new Date(ms).toLocaleDateString()}`;
  return `Opened ${RELATIVE.format(-Math.round(n), unit)}`;
}

/** The shortcut printed on an action. Shown only by layouts that answer to the keys; hidden from assistive tech because the button carries `aria-keyshortcuts`. */
function Keys(props: { keys: string[] }) {
  return (
    <>
      <span class="start-leader" aria-hidden="true" />
      <span class="start-keys" aria-hidden="true">
        <For each={props.keys}>{(k) => <kbd class="start-key">{k}</kbd>}</For>
      </span>
    </>
  );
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
  const [mode, setMode] = createSignal(layoutValue('startScreen'));
  // Only the layouts that print the shortcuts on screen answer to them.
  const shortcuts = () => mode() === 'title-page' || mode() === 'console';
  const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0';
  if (launchMs === undefined) launchMs = performance.now() <= LAUNCH_WINDOW_MS ? Math.round(performance.now()) : null;
  const mod = platform.isMac ? '\u2318' : 'Ctrl';

  onMount(() => {
    let disposed = false;
    let generation = 0;
    let stop: (() => void) | undefined;
    const off = watchLayout('startScreen', (value) => {
      const current = ++generation;
      stop?.();
      stop = undefined;
      setMode(value);
      if (value === 'standard') return;
      void import('@/features/skin/shell/vaultMosaic').then((m) => {
        if (current === generation) stop = m.decorateStartScreen(panel, value);
      }).catch((err) => console.error('start screen decoration failed to load', err));
    });
    // The built-in theme of the last session, so colors and fonts match the layout. Loads after first paint.
    let cancelTheme: (() => void) | undefined;
    void import('@/features/customize/themes/startTheme')
      .then((m) => { if (!disposed) cancelTheme = m.applyStartScreenTheme(); })
      .catch((err) => console.error('start screen theme failed to load', err));
    const onKey = (e: KeyboardEvent) => {
      if (!shortcuts() || disabled() || props.ui.hasModal() || isEditableElement(e.target instanceof Element ? e.target : null) || e.altKey || e.defaultPrevented || !(platform.isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'o' && !e.shiftKey && canPick()) openFolder();
      else if (key === 'n' && !e.shiftKey) void create();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => {
      disposed = true;
      generation++;
      off();
      stop?.();
      cancelTheme?.();
      window.removeEventListener('keydown', onKey);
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
        {
          label: 'Delete vault...',
          icon: 'trash-2',
          danger: true,
          onClick: async () => {
            const ok = await props.ui.confirm({ title: `Delete "${v.name}"?`, message: 'Every note in this vault will be erased. This cannot be undone.', confirmLabel: 'Delete vault', danger: true });
            if (!ok) return;
            await props.host.remove(v.id, true);
            await refetch();
          },
        },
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

  return (
    <div class="start" aria-busy={!!props.busy}>
      <div class="start-panel" ref={panel}>
        <header class="start-brand">
          <TesseraMark size={56} />
          <h1 class="start-title">Tessera</h1>
          <p class="start-sub">Your notes stay plain Markdown files in a folder you choose.</p>
          <p class="start-version">Version {version}</p>
        </header>

        <section class="start-actions" aria-label="Get started">
          <Show
            when={canPick()}
            fallback={
              <Button variant="primary" class="start-primary" icon="plus" disabled={disabled()} onClick={() => void create()} aria-keyshortcuts={shortcuts() ? `${platform.isMac ? 'Meta' : 'Control'}+N` : undefined}>
                <span class="start-action-label">Create new vault</span>
                <Keys keys={[mod, 'N']} />
              </Button>
            }
          >
            <Button variant="primary" class="start-primary" icon="folder-open" disabled={disabled()} onClick={openFolder} aria-keyshortcuts={shortcuts() ? `${platform.isMac ? 'Meta' : 'Control'}+O` : undefined}>
              <span class="start-action-label">Open folder as vault</span>
              <Keys keys={[mod, 'O']} />
            </Button>
          </Show>
          <div class="start-secondary">
            <Show when={canPick()}>
              <Button class="start-secondary-btn" icon="plus" disabled={disabled()} onClick={() => void create()} aria-keyshortcuts={shortcuts() ? `${platform.isMac ? 'Meta' : 'Control'}+N` : undefined}>
                <span class="start-action-label">Create new vault</span>
                <Keys keys={[mod, 'N']} />
              </Button>
            </Show>
            <Button class="start-secondary-btn" icon="sparkles" disabled={disabled()} onClick={demo} data-testid="create-demo">
              <span class="start-action-label">Open demo vault</span>
            </Button>
          </div>
        </section>

        <Show when={vaults()?.length}>
          <section class="start-recent" aria-labelledby="start-recent-title">
            <div class="start-recent-head">
              <h2 class="start-recent-title" id="start-recent-title"><span class="start-recent-prefix">Recent </span>vaults</h2>
              <span class="start-hint" aria-hidden="true">{'\u2191\u2193 choose, \u21b5 open'}</span>
            </div>
            <p class="start-lede">Each tile is a note, colored by folder. Brighter tiles changed this week.</p>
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
                      <span class="start-vault-meta" title={v.location}>{v.location}</span>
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
        <dl class="start-readout">
          <div>
            <dt>Version</dt>
            <dd>{version}</dd>
          </div>
          <Show when={launchMs !== null}>
            <div>
              <dt>Ready in</dt>
              <dd>{launchMs} ms</dd>
            </div>
          </Show>
          <Show when={vaults()}>
            <div>
              <dt>Vaults</dt>
              <dd>{vaults()!.length}</dd>
            </div>
          </Show>
        </dl>
        <footer class="start-foot">
          <span class="start-foot-version">Version {version}</span>
          <span class="start-note">
            <Icon name="info" size={14} />
            Each vault is a folder of plain Markdown files.
          </span>
        </footer>
        <p class="start-status" role="status" aria-live="polite">
          <Show when={opening()}>Opening {opening()}…</Show>
        </p>
      </div>
    </div>
  );
}
