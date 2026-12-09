import { createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { isFeatureEnabled } from '@/bootstrap';
import { Icon } from '@/ui/Icon';
import { SettingRow, Toggle } from '@/ui/primitives/controls';
import { loadFeatureText } from '@/features/lazyFeature';

/** Optional features, each with an on and off switch. Changes apply when the vault reopens. */
export default function FeaturesTab(props: { app: App }) {
  const app = props.app;
  const [features] = createResource(async () => {
    const [{ FEATURES }, { FEATURE_DESCRIPTIONS }] = await Promise.all([import('@/features'), loadFeatureText()]);
    return FEATURES.filter((f) => !f.core).map((f) => ({ ...f, description: FEATURE_DESCRIPTIONS[f.id] ?? f.description }));
  });
  const [changed, setChanged] = createSignal(false);
  return (
    <div class="settings-tab">
      <p class="settings-muted settings-intro">Turn optional features on or off. A feature that is off adds nothing to the interface and does no work in the background.</p>
      <Show when={changed()}>
        <div class="settings-callout" role="status">
          <Icon name="info" size={14} /> Reopen the vault to apply feature changes.
        </div>
      </Show>
      <Show when={features()?.length} fallback={<Show when={!features.loading}><div class="settings-empty"><Icon name="puzzle" size={20} /><p>No optional features are installed.</p></div></Show>}>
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
