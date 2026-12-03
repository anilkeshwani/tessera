import type { App } from '@/core/app';
import { legacyHotkeysToRules } from '@/core/keybindings/file';
import { mapObsidianConfig } from '@/features/customize/obsidianImport/map';

export const OBSIDIAN_HOTKEYS_FILE = '.obsidian/hotkeys.json';

export async function hasObsidianHotkeys(app: App): Promise<boolean> {
  return !!(await app.fs.stat(OBSIDIAN_HOTKEYS_FILE).catch(() => null));
}

/**
 * Reads `.obsidian/hotkeys.json` (never writes it), maps Obsidian command ids to Tessera ones and
 * appends the keys to `.tessera/keybindings.json`, each replacing that command's defaults.
 */
export async function importObsidianHotkeys(app: App): Promise<void> {
  let raw: unknown;
  try {
    if (!(await hasObsidianHotkeys(app))) return app.ui.notice('This vault has no .obsidian/hotkeys.json to import.');
    raw = JSON.parse(await app.fs.readText(OBSIDIAN_HOTKEYS_FILE));
  } catch (err) {
    return app.ui.notice(`Could not read ${OBSIDIAN_HOTKEYS_FILE}: ${(err as Error).message}`, { kind: 'error' });
  }
  const result = mapObsidianConfig({ hotkeys: raw }, { themes: [], snippets: [], hasCommand: (id) => !!app.commands.get(id) });
  const rules = legacyHotkeysToRules(result.hotkeys, app.commands.os);
  if (rules.length) await app.commands.updateUserRules((current) => [...current, ...rules]);
  const n = Object.keys(result.hotkeys).length;
  const skipped = result.skipped.map((s) => `${s.item} (${s.reason})`);
  const msg = n ? `Imported keys for ${n} command${n === 1 ? '' : 's'} from Obsidian.` : 'No Obsidian hotkeys could be imported.';
  app.ui.notice(skipped.length ? `${msg} Skipped: ${skipped.slice(0, 6).join('; ')}${skipped.length > 6 ? `; and ${skipped.length - 6} more` : ''}.` : msg, { timeout: skipped.length ? 9000 : 4000 });
}
