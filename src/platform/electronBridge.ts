import type { App } from '@/core/app';

/**
 * Runs the command ids the native menu sends (`MENU_COMMANDS` in electron/menu.ts) through the app's
 * command registry. Returns the unsubscribe function; outside the Electron shell it does nothing.
 */
export function installElectronBridge(app: App): () => void {
  const native = window.tesseraNative;
  if (app.platform.shell !== 'electron' || !native) return () => {};
  let flushing: Promise<void> | undefined;
  const offFlush = native.onFlushRequest?.(() => flushing ??= (async () => {
    // Editors listen for this event and push their pending saves into `detail`.
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    pending.push(app.settings.flush(), (app.workspace as unknown as { flush?: () => Promise<void> }).flush?.() ?? Promise.resolve());
    await Promise.allSettled(pending);
  })());
  // The accelerator code is only needed in the desktop shell, so it stays out of the web entry chunk.
  let offKeymap = () => {};
  let disposed = false;
  void import('./menuKeymap').then(({ installMenuKeymap }) => {
    if (!disposed) offKeymap = installMenuKeymap(app, native);
  });
  let offBurst = () => {};
  void import('./memoryRelease').then(async ({ releaseAfterIndexing, releaseAfterBursts }) => {
    if ((await releaseAfterIndexing(app, native, () => disposed)) && !disposed) offBurst = releaseAfterBursts(app, native);
  });
  const offCommand = native.onCommand((id) => {
    if (typeof id !== 'string' || !app.commands.get(id)) {
      console.warn(`menu command "${id}" is not registered`);
      return;
    }
    app.commands.execute(id);
  });
  return () => {
    offFlush?.();
    offBurst();
    offCommand();
    disposed = true;
    offKeymap();
  };
}
