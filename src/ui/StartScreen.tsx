import { createResource, createSignal, For, Show } from 'solid-js';
import type { VaultHost, VaultInfo } from '@/platform/vaults';
import { Icon } from './Icon';
import { IconButton } from './primitives/controls';
import type { UiImpl } from './primitives/ui';
import { TesseraMark } from './shell/Mark';

function ago(ms: number): string {
  if (!ms) return 'Never opened';
  const d = (Date.now() - ms) / 1000;
  if (d < 60) return 'Opened just now';
  if (d < 3600) return `Opened ${Math.round(d / 60)} min ago`;
  if (d < 86400) return `Opened ${Math.round(d / 3600)} h ago`;
  if (d < 86400 * 30) return `Opened ${Math.round(d / 86400)} d ago`;
  return `Opened ${new Date(ms).toLocaleDateString()}`;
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

  const run = async (fn: () => Promise<VaultInfo | null>) => {
    if (working()) return;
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
    const name = await props.ui.prompt({ title: 'New vault', placeholder: 'Vault name', confirmLabel: 'Create' });
    if (!name?.trim()) return;
    await run(() => props.host.create(name.trim()));
  };

  const vaultMenu = (v: VaultInfo, e: MouseEvent) => {
    e.stopPropagation();
    props.ui.menu(
      [
        { label: 'Open', icon: 'folder-open', onClick: () => props.onOpen(v.id) },
        { type: 'separator' },
        {
          label: 'Remove from list',
          icon: 'x',
          onClick: async () => {
            await props.host.remove(v.id, false);
            await refetch();
          },
        },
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

  return (
    <div class="start">
      <div class="start-panel">
        <header class="start-brand">
          <TesseraMark size={40} />
          <div>
            <h1 class="start-title">Tessera</h1>
            <p class="start-sub">Choose a vault to open.</p>
          </div>
        </header>

        <section class="start-list" aria-label="Vaults">
          <Show when={!vaults.loading} fallback={<div class="start-loading" />}>
            <Show when={vaults()?.length} fallback={<p class="start-empty">No vaults yet. A vault is a folder of Markdown notes.</p>}>
              <For each={vaults()}>
                {(v) => (
                  <div
                    class="start-vault"
                    classList={{ 'is-busy': props.busy === v.id }}
                    role="button"
                    tabIndex={0}
                    data-vault={v.id}
                    onClick={() => props.onOpen(v.id)}
                    onKeyDown={(e) => e.key === 'Enter' && props.onOpen(v.id)}
                    onContextMenu={(e) => vaultMenu(v, e)}
                  >
                    <span class="start-vault-tile">{v.name.slice(0, 1).toUpperCase()}</span>
                    <span class="start-vault-text">
                      <span class="start-vault-name">{v.name}</span>
                      <span class="start-vault-meta">{v.location}</span>
                    </span>
                    <span class="start-vault-when">{ago(v.lastOpened)}</span>
                    <IconButton icon="ellipsis" label={`Options for ${v.name}`} onClick={(e) => vaultMenu(v, e)} />
                  </div>
                )}
              </For>
            </Show>
          </Show>
        </section>

        <section class="start-actions">
          <button type="button" class="start-action" disabled={working()} onClick={() => void create()}>
            <Icon name="plus" size={18} />
            <span>
              <strong>Create a vault</strong>
              <small>Start with an empty folder of notes.</small>
            </span>
          </button>
          <Show when={props.host.pickFolder}>
            <button type="button" class="start-action" disabled={working()} onClick={() => void run(() => props.host.pickFolder!())}>
              <Icon name="folder-open" size={18} />
              <span>
                <strong>Open a folder</strong>
                <small>Use an existing folder of Markdown files.</small>
              </span>
            </button>
          </Show>
          <button type="button" class="start-action" disabled={working()} onClick={() => void run(() => props.host.createDemo())} data-testid="create-demo">
            <Icon name="sparkles" size={18} />
            <span>
              <strong>Try the demo vault</strong>
              <small>Sample notes that show what Tessera can do.</small>
            </span>
          </button>
        </section>
      </div>
    </div>
  );
}
