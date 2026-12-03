import { createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { explicitAccent } from '@/ui/appearance';
import { BUNDLED_FONTS, bundledFont, type FontRole } from '@/ui/fonts';
import { forcedMode } from '@/ui/themeCatalog';
import { Button, Select, SettingHeading, SettingRow, Slider, TextInput, Toggle } from '@/ui/primitives/controls';

const SWATCHES = ['#6c5ce7', '#2f6fde', '#0f8b8d', '#2e9d5b', '#c2781a', '#d0463c', '#c2417f', '#5f6673'];

type AppearanceKey = keyof Settings['appearance'];

const CUSTOM = '__custom';

/** A select of the bundled fonts for one role, with a text field for any other font-family list. */
function FontPicker(props: { app: App; role: FontRole; key: 'interfaceFont' | 'textFont' | 'monoFont'; label: string }) {
  const s = props.app.settings;
  const value = () => s.store.appearance[props.key];
  const [custom, setCustom] = createSignal(!!value().trim() && !bundledFont(value()));
  const options = () => [
    { value: '', label: 'System default' },
    ...BUNDLED_FONTS.filter((f) => f.roles.includes(props.role)).map((f) => ({ value: f.family, label: f.family })),
    { value: CUSTOM, label: 'Custom' },
  ];
  const selected = () => (custom() ? CUSTOM : bundledFont(value())?.family ?? '');
  return (
    <div class="settings-inline">
      <Select
        value={selected()}
        options={options()}
        aria-label={props.label}
        onChange={(v) => {
          setCustom(v === CUSTOM);
          if (v !== CUSTOM) s.set('appearance', props.key, v);
        }}
      />
      <Show when={custom()}>
        <TextInput value={value()} placeholder="Font family list" aria-label={`${props.label} family list`} onChange={(v) => s.set('appearance', props.key, v)} />
      </Show>
    </div>
  );
}

export default function AppearanceTab(props: { app: App }) {
  const s = props.app.settings;
  const a = () => s.store.appearance;
  const shownScheme = () => forcedMode(a().themeName) ?? a().theme;
  const toggle = (key: AppearanceKey, name: string, desc?: string) => (
    <SettingRow name={name} description={desc}>
      <Toggle value={a()[key] as boolean} onChange={(v) => s.set('appearance', key, v as never)} label={name} />
    </SettingRow>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>Theme</SettingHeading>
      <SettingRow name="Base color scheme" description={forcedMode(a().themeName) ? `The selected theme only has a ${forcedMode(a().themeName)} variant, so it sets the scheme.` : undefined}>
        <div class="seg" role="radiogroup" aria-label="Base color scheme">
          <For each={[{ v: 'light', l: 'Light' }, { v: 'dark', l: 'Dark' }, { v: 'system', l: 'System' }] as const}>
            {(o) => (
              <button
                type="button"
                role="radio"
                aria-checked={shownScheme() === o.v}
                class="seg-item"
                classList={{ 'is-on': shownScheme() === o.v }}
                disabled={!!forcedMode(a().themeName)}
                onClick={() => s.set('appearance', 'theme', o.v)}
              >
                {o.l}
              </button>
            )}
          </For>
        </div>
      </SettingRow>
      <SettingRow name="Accent color" description="Used for links, selection and the active item. Theme default follows the selected theme.">
        <div class="swatches">
          <button
            type="button"
            class="swatch swatch-theme"
            classList={{ 'is-on': !explicitAccent(a().accent) }}
            aria-label="Accent from theme"
            title="Theme default"
            onClick={() => s.set('appearance', 'accent', '')}
          >
            <span class="swatch-theme-mark" aria-hidden="true" />
          </button>
          <For each={SWATCHES}>
            {(c) => (
              <button
                type="button"
                class="swatch"
                classList={{ 'is-on': explicitAccent(a().accent) !== null && a().accent.toLowerCase() === c }}
                style={{ background: c }}
                aria-label={`Accent ${c}`}
                onClick={() => s.set('appearance', 'accent', c)}
              />
            )}
          </For>
          <label class="swatch swatch-custom" title="Custom color">
            <input type="color" value={a().accent || '#6c5ce7'} onInput={(e) => s.set('appearance', 'accent', e.currentTarget.value)} aria-label="Custom accent color" />
          </label>
        </div>
      </SettingRow>
      <SettingHeading>Text</SettingHeading>
      <SettingRow name="Font size" description="Size of note text.">
        <Slider value={a().fontSize} min={12} max={24} onChange={(v) => s.set('appearance', 'fontSize', v)} format={(v) => `${v}px`} aria-label="Font size" />
      </SettingRow>
      <SettingRow name="Interface font" description="Menus, sidebars and settings. Themes can set their own.">
        <FontPicker app={props.app} role="interface" key="interfaceFont" label="Interface font" />
      </SettingRow>
      <SettingRow name="Text font" description="Note text in reading and editing views.">
        <FontPicker app={props.app} role="text" key="textFont" label="Text font" />
      </SettingRow>
      <SettingRow name="Monospace font" description="Code blocks, inline code and source mode.">
        <FontPicker app={props.app} role="mono" key="monoFont" label="Monospace font" />
      </SettingRow>
      {toggle('monoLigatures', 'Font ligatures', 'Join symbol pairs such as => and != in fonts that have programming ligatures, like Fira Code and JetBrains Mono.')}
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
