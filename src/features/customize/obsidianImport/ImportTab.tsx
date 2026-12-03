import { createSignal, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, SettingHeading, SettingRow } from '@/ui/primitives/controls';
import { runImportCommand } from './index';

export default function ImportTab(props: { app: App }) {
  const [busy, setBusy] = createSignal(false);
  const [exists, setExists] = createSignal<boolean | null>(null);
  void props.app.fs.stat('.obsidian').then((s) => setExists(!!s), () => setExists(false));
  return (
    <div class="settings-tab cz-tab">
      <SettingHeading>Import from Obsidian</SettingHeading>
      <p class="settings-muted cz-intro">
        Reads <code>.obsidian/app.json</code>, <code>appearance.json</code>, <code>daily-notes.json</code>, <code>templates.json</code>, <code>hotkeys.json</code> and <code>bookmarks.json</code> and applies what Tessera understands. It never writes to <code>.obsidian</code>.
      </p>
      <Show when={exists() === false}>
        <p class="settings-muted">This vault has no .obsidian folder.</p>
      </Show>
      <SettingRow name="Import settings" description="Run again at any time. Imported values replace the matching Tessera settings.">
        <Button variant="primary" disabled={busy() || exists() === false} onClick={() => { setBusy(true); void runImportCommand(props.app).finally(() => setBusy(false)); }}>Import</Button>
      </SettingRow>
    </div>
  );
}
