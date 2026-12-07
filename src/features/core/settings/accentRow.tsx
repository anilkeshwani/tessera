import { createMemo, createResource, createSignal, For, onCleanup } from 'solid-js';
import type { App } from '@/core/app';
import { appliedAccent, explicitAccent } from '@/ui/appearance';
import { builtinThemeMeta } from '@/ui/themeCatalog';
import { PrefRow } from './prefRows';

/** One named accent. `color` is a `#rrggbb` string. */
export interface AccentChoice {
  name: string;
  color: string;
}

/**
 * The accents offered when the active theme names none. Violet differs by one step from the
 * built-in accent `#6c5ce7`, which the appearance code treats as "no explicit accent".
 */
export const DEFAULT_ACCENTS: AccentChoice[] = [
  { name: 'Violet', color: '#6d5de8' },
  { name: 'Blue', color: '#2f6fde' },
  { name: 'Teal', color: '#0f8b8d' },
  { name: 'Green', color: '#2e9d5b' },
  { name: 'Amber', color: '#c2781a' },
  { name: 'Red', color: '#d0463c' },
  { name: 'Pink', color: '#c2417f' },
  { name: 'Slate', color: '#5f6673' },
];

export const DEFAULT_ACCENT_LABEL = 'Accent color';

/** The color an accent actually takes: the appearance code clamps and nudges lightness, so the swatch shows the applied value. */
export function swatchColor(hex: string, dark = false): string {
  const a = appliedAccent(hex, dark);
  return a ? `hsl(${a.h} ${a.s}% ${a.l}%)` : hex;
}

/** The accent presets and row label of the active theme. Falls back to the stock list until the theme controller is ready. */
function useThemeAccents(app: App) {
  const [ctl] = createResource(() => import('@/features/customize/themes/index').then((m) => m.themeControllerReady(app)));
  const info = createMemo(() => {
    const c = ctl();
    return c ? c.themes().find((t) => t.key === c.active()) : undefined;
  });
  return {
    choices: () => (info()?.accents?.length ? info()!.accents! : DEFAULT_ACCENTS),
    label: () => info()?.accentLabel ?? DEFAULT_ACCENT_LABEL,
  };
}

/**
 * The accent row: the theme's own accent, a swatch per named preset and a free color picker. Names
 * are the swatches' accessible names and tooltips; a theme can also show them under the swatches.
 */
export function AccentRow(props: { app: App }) {
  const s = props.app.settings;
  const value = () => s.store.appearance.accent;
  const { choices, label } = useThemeAccents(props.app);
  const explicit = () => explicitAccent(value()) !== null;
  const picked = (c: AccentChoice) => explicit() && value().trim().toLowerCase() === c.color;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const [systemDark, setSystemDark] = createSignal(system.matches);
  const updateScheme = (e: MediaQueryListEvent) => setSystemDark(e.matches);
  system.addEventListener('change', updateScheme);
  onCleanup(() => system.removeEventListener('change', updateScheme));
  const customStart = () => {
    const { theme, themeName, forcedMode } = s.store.appearance;
    if (!themeName.startsWith('builtin:')) return;
    const scheme = forcedMode ?? (theme === 'system' ? (systemDark() ? 'dark' : 'light') : theme);
    return builtinThemeMeta(themeName.slice(8))?.swatch[scheme]?.[3];
  };
  return (
    <PrefRow
      name={label()}
      description="Choose a color for links, selection, focus rings and primary buttons."
      dirty={!!value()}
      onReset={() => s.set('appearance', 'accent', '')}
      resetLabel="accent color"
    >
      <div class="swatches" role="group" aria-label={label()} data-accent-row>
        <button type="button" class="swatch-item" classList={{ 'is-on': !explicit() }} aria-pressed={!explicit()} aria-label="Accent from theme" title="From theme" onClick={() => s.set('appearance', 'accent', '')}>
          <span class="swatch swatch-theme" />
          <span class="swatch-name" aria-hidden="true">From theme</span>
        </button>
        <For each={choices()}>
          {(c) => (
            <button type="button" class="swatch-item" classList={{ 'is-on': picked(c) }} aria-pressed={picked(c)} aria-label={`Accent ${c.name}`} title={c.name} data-accent={c.color} onClick={() => s.set('appearance', 'accent', c.color)}>
              <span class="swatch" style={{ background: swatchColor(c.color) }} />
              <span class="swatch-name" aria-hidden="true">{c.name}</span>
            </button>
          )}
        </For>
        <label class="swatch-item swatch-custom-item" title="Custom color">
          <span class="swatch swatch-custom">
            <input type="color" value={value() || customStart() || '#6d5de8'} onInput={(e) => s.set('appearance', 'accent', e.currentTarget.value)} aria-label="Custom accent color" />
          </span>
          <span class="swatch-name" aria-hidden="true">Custom</span>
        </label>
      </div>
    </PrefRow>
  );
}
