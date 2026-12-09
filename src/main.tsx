import { createSignal, lazy, Match, onMount, Suspense, Switch } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { getVaultHost } from '@/platform/host';
import { platform } from '@/platform/platform';
import { registerServiceWorker } from '@/platform/pwa';
import { createApp, disposeApp } from './bootstrap';
import { applyPlatformClasses, applySystemTheme } from './ui/appearance';
import { loadFeatureText } from './features/lazyFeature';
import { loadIcons } from './ui/icons';
import { preloadUi, UiImpl, UiLayer } from './ui/primitives/ui';
import { Shell } from './ui/shell/Shell';
import type { WorkspaceImpl } from './ui/workspace/workspace';
import './styles/index.css';

declare global {
  interface Window {
    /** Test hook: closes the open vault and opens it again, as a reload would. */
    __tesseraReopen?: () => Promise<void>;
  }
}

performance.mark('tessera:main-start');
const host = getVaultHost();
const ui = new UiImpl();
const StartScreen = lazy(() => import('./ui/StartScreen').then(m => ({ default: m.StartScreen })));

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
      const show = (a: App) => {
        (a.workspace as WorkspaceImpl).onSwitchVault = () => void close();
        stopSystemTheme?.();
        stopSystemTheme = null;
        setVaultId(id);
        setApp(a);
        document.title = `${a.vault.name} - Tessera`;
      };
      const a = await createApp(fs, { ui, onShell: show });
      performance.mark('tessera:app-created');
      show(a);
    } catch (err) {
      console.error('could not open vault', err);
      // The shell may already show a half-opened vault; close it so the start screen returns.
      await close().catch(() => {});
      const message = (err as Error).message;
      // The server said the folder of a remote vault is gone; a dialog offers what can be done about it.
      if (message.includes('"kind":"vault-missing"')) void import('./features/remote/missingAtOpen').then((m) => m.missingAtOpen(ui, host, id, message, () => void open(id)));
      else ui.notice(`Could not open the vault: ${message}`, { kind: 'error' });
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
          <Suspense fallback={<div class="boot" aria-busy="true" />}>
            <StartScreen host={host} ui={ui} onOpen={(id) => void open(id)} busy={busy()} />
          </Suspense>
        </Match>
      </Switch>
      <UiLayer ui={ui} />
    </>
  );
}

render(() => <Root />, document.getElementById('app')!);

// Icons outside the startup set and the lazy features' palette text arrive right after the first frame.
requestAnimationFrame(() => setTimeout(() => {
  void loadIcons().catch(() => {});
  void loadFeatureText().catch(() => {});
  preloadUi();
}, 0));

// Web shell only (registerServiceWorker checks); after load, so installing never competes with startup.
window.addEventListener(
  'load',
  () =>
    void registerServiceWorker({
      onUpdateReady: (apply) =>
        void ui
          .confirm({ title: 'Update ready', message: 'A new version of Tessera is installed. Reload now to use it?', confirmLabel: 'Reload' })
          .then((ok) => ok && apply()),
    }).catch((err) => console.warn('service worker registration failed', err)),
  { once: true },
);
