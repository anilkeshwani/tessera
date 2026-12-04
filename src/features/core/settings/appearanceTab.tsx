import { createSignal, For, lazy, Show, Suspense } from 'solid-js';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { explicitAccent } from '@/ui/appearance';
import { BUNDLED_FONTS, bundledFont, fontStack, type FontRole } from '@/ui/fonts';
import { Icon } from '@/ui/Icon';
import { Select, SettingHeading, SettingRow, Slider, TextInput, Toggle } from '@/ui/primitives/controls';
import { Pref, PrefRow, prefs } from './prefRows';

const SWATCHES = ['#6c5ce7', '#2f6fde', '#0f8b8d', '#2e9d5b', '#c2781a', '#d0463c', '#c2417f', '#5f6673'];
const CUSTOM = '__custom';
const SAMPLE = 'The quick brown fox jumps over the lazy dog. 0123456789';

type AppearanceKey = keyof Settings['appearance'];
type FontKey = 'interfaceFont' | 'textFont' | 'monoFont';

// The picker is a separate chunk of the themes feature, so the rest of this tab paints first.
const ThemePicker = lazy(() => import('@/features/customize/themes/ThemesTab').then((m) => ({ default: m.ThemePicker })));
const ThemeLayout = lazy(() => import('@/features/customize/themes/ThemesTab').then((m) => ({ default: m.ThemeLayout })));

/** One font role: a select of the bundled fonts, a field for any other font-family list and a sample line set in the choice. */
function FontRow(props: { app: App; role: FontRole; key: FontKey; name: string; description: string }) {
  const s = props.app.settings;
  const value = () => s.store.appearance[props.key];
  const [custom, setCustom] = createSignal(!!value().trim() && !bundledFont(value()));
  const options = () => [
    { value: '', label: 'System default' },
    ...BUNDLED_FONTS.filter((f) => f.roles.includes(props.role)).map((f) => ({ value: f.family, label: f.family })),
    { value: CUSTOM, label: 'Custom' },
  ];
  const selected = () => (custom() ? CUSTOM : bundledFont(value())?.family ?? '');
  const sampleFont = () => (value().trim() ? fontStack(value(), `var(--font-${props.role}-default)`) : `var(--font-${props.role})`);
  return (
    <PrefRow
      name={props.name}
      dirty={!!value().trim()}
      onReset={() => {
        setCustom(false);
        s.set('appearance', props.key, '');
      }}
      description={
        <>
          {props.description}
          <span class="settings-sample settings-font-sample" style={{ 'font-family': sampleFont() }}>{SAMPLE}</span>
        </>
      }
    >
      <div class="settings-inline">
        <Show when={custom()}>
          <TextInput value={value()} placeholder="Font family list" aria-label={`${props.name} family list`} onChange={(v) => s.set('appearance', props.key, v)} />
        </Show>
        <Select
          value={selected()}
          options={options()}
          aria-label={props.name}
          onChange={(v) => {
            setCustom(v === CUSTOM);
            if (v !== CUSTOM) s.set('appearance', props.key, v);
          }}
        />
      </div>
    </PrefRow>
  );
}

const SCHEMES = [{ v: 'light', l: 'Light', i: 'sun' }, { v: 'dark', l: 'Dark', i: 'moon' }, { v: 'system', l: 'System', i: 'monitor' }] as const;

export default function AppearanceTab(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const a = () => s.store.appearance;
  const p = prefs(app);
  const forced = () => a().forcedMode;
  const shownScheme = () => forced() ?? a().theme;
  const toggle = (key: AppearanceKey, name: string, desc?: string) => (
    <Pref app={app} group="appearance" key={key} name={name} description={desc}>
      <Toggle value={a()[key] as boolean} onChange={(v) => s.set('appearance', key, v as never)} label={name} />
    </Pref>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>Color</SettingHeading>
      <Pref app={app} group="appearance" key="theme" name="Base color scheme" description={forced() ? `The selected theme only has a ${forced()} variant, so it sets the scheme.` : 'Light, dark, or follow the operating system.'}>
        <div class="seg" role="radiogroup" aria-label="Base color scheme">
          <For each={SCHEMES}>
            {(o) => (
              <button type="button" role="radio" aria-checked={shownScheme() === o.v} class="seg-item" classList={{ 'is-on': shownScheme() === o.v }} disabled={!!forced()} onClick={() => s.set('appearance', 'theme', o.v)}>
                <Icon name={o.i} size={14} />
                {o.l}
              </button>
            )}
          </For>
        </div>
      </Pref>
      <PrefRow name="Accent color" description="Links, selection, focus rings and primary buttons. Theme default follows the selected theme." dirty={!!a().accent} onReset={() => s.set('appearance', 'accent', '')}>
        <div class="swatches" role="group" aria-label="Accent color">
          <button type="button" class="swatch swatch-theme" classList={{ 'is-on': !explicitAccent(a().accent) }} aria-label="Accent from theme" title="Theme default" onClick={() => s.set('appearance', 'accent', '')}>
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
      </PrefRow>

      <SettingHeading>Theme</SettingHeading>
      <Suspense fallback={<div class="cz-picker-loading" />}>
        <ThemePicker app={app} />
      </Suspense>

      <SettingHeading>Layout</SettingHeading>
      <Suspense fallback={<div class="cz-picker-loading" />}>
        <ThemeLayout app={app} />
      </Suspense>

      <SettingHeading>Text</SettingHeading>
      <Pref app={app} group="appearance" key="fontSize" name="Font size" description="Size of note text.">
        <Slider value={a().fontSize} min={12} max={24} onInput={(v) => s.set('appearance', 'fontSize', v)} onChange={(v) => s.set('appearance', 'fontSize', v)} format={(v) => `${v}px`} aria-label="Font size" />
      </Pref>
      <PrefRow name="Line height" description="Space between lines of note text." dirty={p.dataDirty('lineHeight', 1.6)} onReset={p.dataReset('lineHeight', 1.6)}>
        <Slider
          value={Number(s.data('lineHeight', 1.6))}
          min={1.2}
          max={2}
          step={0.05}
          onInput={(v) => s.setData('lineHeight', v)}
          onChange={(v) => s.setData('lineHeight', v)}
          format={(v) => v.toFixed(2)}
          aria-label="Line height"
        />
      </PrefRow>
      <SettingRow name="Sample" class="settings-sample-row" vertical>
        <div class="settings-sample settings-text-sample">
          <h4>A note about reading</h4>
          <p>
            Good typography keeps long notes easy on the eyes. This paragraph follows your text font, size and line height, with <code>inline code</code> in your monospace font.
          </p>
          <pre><code>{'const same = a => b; // ligatures: => != === <='}</code></pre>
        </div>
      </SettingRow>
      {toggle('readableLineLength', 'Readable line length', 'Limit the width of note text.')}
      {toggle('showInlineTitle', 'Show inline title', 'The file name as an editable heading at the top of a note.')}

      <SettingHeading>Fonts</SettingHeading>
      <FontRow app={app} role="interface" key="interfaceFont" name="Interface font" description="Menus, sidebars and settings. Themes can set their own." />
      <FontRow app={app} role="text" key="textFont" name="Text font" description="Note text in reading and editing views." />
      <FontRow app={app} role="mono" key="monoFont" name="Monospace font" description="Code blocks, inline code and source mode." />
      {toggle('monoLigatures', 'Font ligatures', 'Join symbol pairs such as => and != in fonts that have programming ligatures, like Fira Code and JetBrains Mono.')}
    </div>
  );
}
