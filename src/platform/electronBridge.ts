import type { App } from '@/core/app';

/**
 * Runs the command ids the native menu sends (`MENU_COMMANDS` in electron/menu.ts) through the app's
 * command registry. Returns the unsubscribe function; outside the Electron shell it does nothing.
 */
export function installElectronBridge(app: App): () => void {
  const native = window.tesseraNative;
  if (app.platform.shell !== 'electron' || !native) return () => {};
  return native.onCommand((id) => {
    if (typeof id !== 'string' || !app.commands.get(id)) {
      console.warn(`menu command "${id}" is not registered`);
      return;
    }
    app.commands.execute(id);
  });
}
