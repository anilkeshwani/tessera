import { createSignal, For, lazy, Show, Suspense } from 'solid-js';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { BUNDLED_FONTS, bundledFont, fontStack, type FontRole } from '@/ui/fonts';
import { Icon } from '@/ui/Icon';
import { Select, SettingHeading, Slider, TextInput, Toggle } from '@/ui/primitives/controls';
import { AccentRow } from './accentRow';
import { Pref, PrefRow, prefs } from './prefRows';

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

/** A sample page set in the live theme, fonts, accent and text size. It reads only CSS variables, so it follows every change as it happens. */
function PagePreview() {
  return (
    <div class="settings-sample settings-page-preview" aria-hidden="true" data-testid="appearance-preview">
      <div class="settings-page-body settings-text-sample">
        <div class="settings-page-text">
          <h4>A note about reading</h4>
          <p>
            Good typography keeps long notes easy on the eyes. This paragraph follows your text font, size and line height, with a <a class="settings-page-link">link</a>, <mark>a highlight</mark>
            <sup class="settings-page-note-ref">1</sup> and <code>inline code</code> in your monospace font.
          </p>
          <p class="settings-page-chips">
            <span class="settings-page-chip">Primary</span>
            <span class="settings-page-selection">Selected text</span>
          </p>
        </div>
        <aside class="settings-page-margin">
          <sup>1</sup> Margin notes sit beside the line that cites them.
        </aside>
      </div>
    </div>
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
      <PagePreview />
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
      <AccentRow app={app} />

      <SettingHeading>Theme</SettingHeading>
      <Suspense fallback={<div class="cz-picker-loading" />}>
        <ThemePicker app={app} />
      </Suspense>

      <SettingHeading>Layout</SettingHeading>
      <Suspense fallback={<div class="cz-picker-loading" />}>
        <ThemeLayout app={app} />
      </Suspense>

      <SettingHeading>Text</SettingHeading>
      <Pref app={app} group="appearance" key="fontSize" name="Font size" description="Size of note text. The default matches the sidebars, or 16px on phones and tablets.">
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
