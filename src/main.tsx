import { createSignal, Match, onMount, Switch } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { getVaultHost } from '@/platform/host';
import { platform } from '@/platform/platform';
import { createApp, disposeApp } from './bootstrap';
import { applyPlatformClasses, applySystemTheme } from './ui/appearance';
import { UiImpl, UiLayer } from './ui/primitives/ui';
import { Shell } from './ui/shell/Shell';
import { StartScreen } from './ui/StartScreen';
import type { WorkspaceImpl } from './ui/workspace/workspace';
import './styles/index.css';

declare global {
  interface Window {
    /** Test hook: closes the open vault and opens it again, as a reload would. */
    __tesseraReopen?: () => Promise<void>;
  }
}

const host = getVaultHost();
const ui = new UiImpl();

function Root() {
  const [app, setApp] = createSignal<App | null>(null);
  const [vaultId, setVaultId] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [booting, setBooting] = createSignal(true);
  let stopSystemTheme: (() => void) | null = applySystemTheme();

  const close = async () => {
    const a = app();
    if (!a) return;
    setApp(null);
    document.body.classList.remove('has-vault');
    await disposeApp(a);
    stopSystemTheme = applySystemTheme();
  };

  const open = async (id: string) => {
    if (busy()) return;
    setBusy(id);
    try {
      await close();
      const fs = await host.open(id);
      const a = await createApp(fs, { ui });
      (a.workspace as WorkspaceImpl).onSwitchVault = () => void close();
      stopSystemTheme?.();
      stopSystemTheme = null;
      setVaultId(id);
      setApp(a);
      document.title = `${a.vault.name} - Tessera`;
    } catch (err) {
      console.error('could not open vault', err);
      ui.notice(`Could not open the vault: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setBusy(null);
      setBooting(false);
    }
  };

  window.__tesseraReopen = async () => {
    const id = vaultId();
    if (!id) return;
    await close();
    await open(id);
  };

  onMount(async () => {
    applyPlatformClasses(platform);
    try {
      const last = await host.lastOpenedId();
      if (last) return void (await open(last));
    } catch (err) {
      console.warn('could not reopen the last vault', err);
    }
    setBooting(false);
  });

  return (
    <>
      <Switch>
        <Match when={app()} keyed>
          {(a) => <Shell app={a} />}
        </Match>
        <Match when={booting()}>
          <div class="boot" aria-busy="true" />
        </Match>
        <Match when={true}>
          <StartScreen host={host} ui={ui} onOpen={(id) => void open(id)} busy={busy()} />
        </Match>
      </Switch>
      <UiLayer ui={ui} />
    </>
  );
}

render(() => <Root />, document.getElementById('app')!);
