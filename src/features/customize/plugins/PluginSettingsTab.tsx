import { For, Match, Switch } from 'solid-js';
import { SettingRow, Select, TextInput, Toggle } from '@/ui/primitives/controls';
import type { SettingsView } from './api';

/** Body of a plugin's settings tab, built from the plugin's declarative schema. */
export function pluginSettingsComponent(view: SettingsView) {
  return () => (
    <div class="settings-tab cz-tab">
      <For each={view.schema()}>
        {(f) => (
          <SettingRow name={f.name} description={f.description}>
            <Switch>
              <Match when={f.type === 'toggle'}>
                <Toggle value={view.get(f.key) === true} onChange={(v) => view.set(f.key, v)} label={f.name} />
              </Match>
              <Match when={f.type === 'text'}>
                <TextInput value={String(view.get(f.key) ?? '')} placeholder={f.type === 'text' ? f.placeholder : undefined} onChange={(v) => view.set(f.key, v)} aria-label={f.name} />
              </Match>
              <Match when={f.type === 'number'}>
                <TextInput
                  type="number"
                  value={String(view.get(f.key) ?? '')}
                  aria-label={f.name}
                  onChange={(v) => {
                    let n = Number(v);
                    if (!Number.isFinite(n) || v.trim() === '') return;
                    if (f.type === 'number') {
                      if (f.min !== undefined) n = Math.max(f.min, n);
                      if (f.max !== undefined) n = Math.min(f.max, n);
                    }
                    view.set(f.key, n);
                  }}
                />
              </Match>
              <Match when={f.type === 'select'}>
                <Select value={String(view.get(f.key) ?? '')} options={f.type === 'select' ? f.options : []} onChange={(v) => view.set(f.key, v)} aria-label={f.name} />
              </Match>
            </Switch>
          </SettingRow>
        )}
      </For>
    </div>
  );
}
