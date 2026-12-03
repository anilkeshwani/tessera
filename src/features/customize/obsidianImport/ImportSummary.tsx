import { For, Show } from 'solid-js';
import { Button } from '@/ui/primitives/controls';
import type { ImportResult } from './map';

/** Body of the dialog shown after an import. */
export function ImportSummary(props: { result: ImportResult; close: () => void; note?: string }) {
  const r = () => props.result;
  return (
    <div class="cz-summary" data-testid="obsidian-import-summary">
      <Show when={props.note}>
        <p class="settings-muted">{props.note}</p>
      </Show>
      <Show when={r().imported.length} fallback={<p>Nothing could be imported.</p>}>
        <h4 class="cz-summary-head">Imported ({r().imported.length})</h4>
        <ul class="cz-summary-list">
          <For each={r().imported}>{(i) => <li>{i}</li>}</For>
        </ul>
      </Show>
      <Show when={r().skipped.length}>
        <h4 class="cz-summary-head">Skipped ({r().skipped.length})</h4>
        <ul class="cz-summary-list">
          <For each={r().skipped}>{(s) => <li><span>{s.item}</span> <span class="settings-muted">{s.reason}</span></li>}</For>
        </ul>
      </Show>
      <p class="settings-muted">Tessera read your Obsidian settings and changed only its own files. The .obsidian folder is untouched.</p>
      <div class="cz-summary-actions">
        <Button variant="primary" onClick={props.close}>Done</Button>
      </div>
    </div>
  );
}

export default ImportSummary;
