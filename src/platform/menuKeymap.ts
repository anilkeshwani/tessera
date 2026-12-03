import type { App } from '@/core/app';
import { toElectronAccelerator } from '@/core/keybindings/keyFormats';
import { MENU_COMMAND_IDS } from './menuCommands';
import type { TesseraNative } from './tesseraNative';

/**
 * The accelerator each native menu item shows: the command's first single-step binding that applies
 * outside any focus context, else its first single-step binding. Chords have no accelerator.
 */
export function menuKeymap(app: App): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const id of MENU_COMMAND_IDS) {
    const list = app.commands.keybindingsFor(id).filter((b) => b.chords.length === 1);
    const b = list.find((x) => !x.when) ?? list[0];
    out[id] = b ? toElectronAccelerator(b.key, app.commands.os) : null;
  }
  return out;
}

/** Sends the menu keymap to the main process now, whenever bindings change and when the window gains focus. */
export function installMenuKeymap(app: App, native: TesseraNative): () => void {
  let last = '';
  const sendKeymap = () => {
    const map = menuKeymap(app);
    const json = JSON.stringify(map);
    if (json === last) return;
    last = json;
    native.setMenuKeymap?.(map);
  };
  sendKeymap();
  const offKeymap = app.commands.on('keymap', sendKeymap);
  // The menu is shared by all windows, so the window that gains focus sends its keymap again.
  const onFocus = () => {
    last = '';
    sendKeymap();
  };
  window.addEventListener('focus', onFocus);
  return () => {
    offKeymap();
    window.removeEventListener('focus', onFocus);
  };
}
