import { createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { isFeatureEnabled } from '@/bootstrap';
import { SettingRow, Toggle } from '@/ui/primitives/controls';

export default function FeaturesTab(props: { app: App }) {
  const app = props.app;
  const [features] = createResource(async () => (await import('@/features')).FEATURES.filter((f) => !f.core));
  const [changed, setChanged] = createSignal(false);
  return (
    <div class="settings-tab">
      <Show when={changed()}>
        <div class="settings-callout">Reopen the vault to apply feature changes.</div>
      </Show>
      <Show when={features()?.length} fallback={<p class="settings-muted">No optional features are installed.</p>}>
        <For each={features()}>
          {(f) => (
            <SettingRow name={f.name} description={f.description}>
              <Toggle
                value={(app.settings.store.features[f.id], isFeatureEnabled(app, f))}
                label={f.name}
                onChange={(v) => {
                  app.settings.set('features', f.id, v);
                  setChanged(true);
                }}
              />
            </SettingRow>
          )}
        </For>
      </Show>
    </div>
  );
}
