import type { App } from '@/core/app';
import { metadataSettled } from '@/core/metadata';

/**
 * Runs the command ids the native menu sends (`MENU_COMMANDS` in electron/menu.ts) through the app's
 * command registry. Returns the unsubscribe function; outside the Electron shell it does nothing.
 */
export function installElectronBridge(app: App): () => void {
  const native = window.tesseraNative;
  if (app.platform.shell !== 'electron' || !native) return () => {};
  const offFlush = native.onFlushRequest?.(async () => {
    // Editors listen for this event and push their pending saves into `detail`.
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    pending.push(app.settings.flush(), (app.workspace as unknown as { flush?: () => Promise<void> }).flush?.() ?? Promise.resolve());
    await Promise.allSettled(pending);
  });
  // The accelerator code is only needed in the desktop shell, so it stays out of the web entry chunk.
  let offKeymap = () => {};
  let disposed = false;
  void import('./menuKeymap').then(({ installMenuKeymap }) => {
    if (!disposed) offKeymap = installMenuKeymap(app, native);
  });
  void releaseAfterIndexing(app, native, () => disposed);
  const offCommand = native.onCommand((id) => {
    if (typeof id !== 'string' || !app.commands.get(id)) {
      console.warn(`menu command "${id}" is not registered`);
      return;
    }
    app.commands.execute(id);
  });
  return () => {
    offFlush?.();
    offCommand();
    disposed = true;
    offKeymap();
  };
}

/**
 * V8 leaves the garbage of the initial index (note text read over IPC, parse results, persistence
 * buffers) uncollected at idle, about 200 MB of renderer footprint on a 10,000-note vault. Once indexing,
 * the persist flush and the search load are done, ask for it back once.
 */
async function releaseAfterIndexing(app: App, native: NonNullable<Window['tesseraNative']>, disposed: () => boolean): Promise<void> {
  if (!native.releaseMemory) return;
  try {
    await metadataSettled(app.metadata);
    await (app.search as { ensureLoaded?: () => Promise<void> }).ensureLoaded?.();
  } catch {
    return;
  }
  if (!disposed()) native.releaseMemory();
}
