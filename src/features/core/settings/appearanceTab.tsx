import { For } from 'solid-js';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { Button, Select, SettingHeading, SettingRow, Slider, TextInput, Toggle } from '@/ui/primitives/controls';

const SWATCHES = ['#6c5ce7', '#2f6fde', '#0f8b8d', '#2e9d5b', '#c2781a', '#d0463c', '#c2417f', '#5f6673'];

type AppearanceKey = keyof Settings['appearance'];

export default function AppearanceTab(props: { app: App }) {
  const s = props.app.settings;
  const a = () => s.store.appearance;
  const toggle = (key: AppearanceKey, name: string, desc?: string) => (
    <SettingRow name={name} description={desc}>
      <Toggle value={a()[key] as boolean} onChange={(v) => s.set('appearance', key, v as never)} label={name} />
    </SettingRow>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>Theme</SettingHeading>
      <SettingRow name="Base color scheme">
        <div class="seg" role="radiogroup" aria-label="Base color scheme">
          <For each={[{ v: 'light', l: 'Light' }, { v: 'dark', l: 'Dark' }, { v: 'system', l: 'System' }] as const}>
            {(o) => (
              <button type="button" role="radio" aria-checked={a().theme === o.v} class="seg-item" classList={{ 'is-on': a().theme === o.v }} onClick={() => s.set('appearance', 'theme', o.v)}>
                {o.l}
              </button>
            )}
          </For>
        </div>
      </SettingRow>
      <SettingRow name="Accent color" description="Used for links, selection and the active item.">
        <div class="swatches">
          <For each={SWATCHES}>
            {(c) => (
              <button
                type="button"
                class="swatch"
                classList={{ 'is-on': a().accent.toLowerCase() === c }}
                style={{ background: c }}
                aria-label={`Accent ${c}`}
                onClick={() => s.set('appearance', 'accent', c)}
              />
            )}
          </For>
          <label class="swatch swatch-custom" title="Custom color">
            <input type="color" value={a().accent} onInput={(e) => s.set('appearance', 'accent', e.currentTarget.value)} aria-label="Custom accent color" />
          </label>
        </div>
      </SettingRow>
      <SettingHeading>Text</SettingHeading>
      <SettingRow name="Font size" description="Size of note text.">
        <Slider value={a().fontSize} min={12} max={24} onChange={(v) => s.set('appearance', 'fontSize', v)} format={(v) => `${v}px`} aria-label="Font size" />
      </SettingRow>
      <SettingRow name="Interface font" description="Leave empty for the system font.">
        <TextInput value={a().interfaceFont} placeholder="System default" onChange={(v) => s.set('appearance', 'interfaceFont', v)} />
      </SettingRow>
      <SettingRow name="Text font" description="Font for note text in reading and editing views.">
        <TextInput value={a().textFont} placeholder="System default" onChange={(v) => s.set('appearance', 'textFont', v)} />
      </SettingRow>
      <SettingRow name="Monospace font" description="Code blocks, inline code and source mode.">
        <TextInput value={a().monoFont} placeholder="System default" onChange={(v) => s.set('appearance', 'monoFont', v)} />
      </SettingRow>
      {toggle('readableLineLength', 'Readable line length', 'Limit the width of note text.')}
      <SettingHeading>Interface</SettingHeading>
      {toggle('showInlineTitle', 'Show inline title', 'The file name as an editable heading at the top of a note.')}
      {toggle('showTabTitleBar', 'Show tab title bar', 'The header with navigation and title above each tab.')}
      {toggle('showRibbon', 'Show ribbon', 'The column of icons at the far left.')}
      {toggle('showStatusBar', 'Show status bar')}
      <SettingRow name="Zoom" description="Scales the whole interface.">
        <div class="settings-inline">
          <Select
            value={String(props.app.settings.data('zoom', 1))}
            options={['0.8', '0.9', '1', '1.1', '1.2', '1.3', '1.5'].map((z) => ({ value: z, label: `${Math.round(Number(z) * 100)}%` }))}
            onChange={(v) => s.setData('zoom', Number(v))}
            aria-label="Zoom"
          />
          <Button variant="ghost" onClick={() => s.setData('zoom', 1)}>Reset</Button>
        </div>
      </SettingRow>
    </div>
  );
}
