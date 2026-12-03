import { createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { PRESETS, type KeymapPreset } from '@/core/keybindings/presetInfo';
import { KeyCombo } from '@/ui/KeyCombo';
import { Button, Select, SettingRow } from '@/ui/primitives/controls';
import { openKeybindings } from '../keybindings';

/** The Hotkeys settings tab: the keymap preset and a way into the shortcut editor. */
export default function HotkeysTab(props: { app: App }) {
  const app = props.app;
  const [rev, setRev] = createSignal(0);
  onCleanup(app.commands.on('keymap', () => setRev((n) => n + 1)));
  const userRules = () => (rev(), app.commands.userRules().length);
  const open = (mode: 'table' | 'json') => {
    openKeybindings(app, mode);
    // The editor is a tab; close the settings dialog so it is visible.
    document.querySelector<HTMLElement>('.modal-settings')?.closest('.modal-layer')?.querySelector<HTMLElement>('.modal-backdrop')?.click();
  };
  const shortcutKey = () => (rev(), app.commands.primaryBinding('app:open-hotkeys')?.key);
  return (
    <div class="settings-tab kb-settings">
      <SettingRow name="Keyboard shortcuts" description="Search, rebind and remove shortcuts in the shortcut editor. Changes are saved to .tessera/keybindings.json.">
        <Button variant="primary" icon="keyboard" onClick={() => open('table')}>
          Open keyboard shortcuts
        </Button>
      </SettingRow>
      <Show when={shortcutKey()}>
        {(k) => (
          <p class="kb-settings-hint">
            Open it from anywhere with <KeyCombo commands={app.commands} sequence={k()} />.
          </p>
        )}
      </Show>
      <SettingRow name="Keymap" description={PRESETS.find((p) => p.id === app.settings.store.keymapPreset)?.description}>
        <Select<KeymapPreset>
          aria-label="Keymap preset"
          value={app.settings.store.keymapPreset}
          options={PRESETS.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(v) => app.settings.set('keymapPreset', v)}
        />
      </SettingRow>
      <SettingRow name="Custom rules" description={userRules() ? `${userRules()} rule${userRules() === 1 ? '' : 's'} in keybindings.json.` : 'No custom rules yet.'}>
        <Button icon="file-json" onClick={() => open('json')}>
          Edit JSON
        </Button>
      </SettingRow>
    </div>
  );
}
