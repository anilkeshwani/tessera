import { For, lazy, Show, Suspense } from 'solid-js';
import type { App } from '@/core/app';
import { LAYOUT_KEYS, LAYOUT_OPTIONS, mergeLayout, type LayoutKey } from '@/core/skin/layout';
import { PrefRow } from '@/features/core/settings/prefRows';
import { platform } from '@/platform/platform';
import { Button, Select } from '@/ui/primitives/controls';
import type { ThemeController } from './controller';
import { LAYOUT_LABELS, layoutValueLabel } from './layoutLabels';

const THEME_DEFAULT = '';

// The folder colors live with the skin modules, so their code loads only while the option is on.
const FolderColorSettings = lazy(() => import('./FolderColorSettings'));

/** Vibrancy needs the macOS window material, which only the Electron app on a Mac has. */
const shownKeys = (): LayoutKey[] => LAYOUT_KEYS.filter((k) => k !== 'vibrancy' || (platform.shell === 'electron' && platform.isMac));

/**
 * One row per layout option. Each select offers "Default (X)", the theme's own value, and every explicit
 * value; picking the theme default removes the override, so a later theme change carries through.
 */
export function LayoutSettings(props: { c: ThemeController; app: App }) {
  const c = props.c;
  const fromTheme = () => mergeLayout(c.themeLayout(c.active()));
  const hasOverrides = () => Object.keys(c.overrides()).length > 0;
  return (
    <div class="cz-layout" data-anchor="layout">
      <p class="settings-muted cz-intro">Switches that change how the app is laid out. A theme can set them; your choices here win over the theme.</p>
      <For each={shownKeys()}>
        {(key) => {
          const label = LAYOUT_LABELS[key];
          const override = () => c.overrides()[key] as string | undefined;
          const options = () => [
            { value: THEME_DEFAULT, label: `Default (${layoutValueLabel(fromTheme()[key]).toLowerCase()})` },
            ...(LAYOUT_OPTIONS[key] as readonly string[]).map((v) => ({ value: v, label: layoutValueLabel(v) })),
          ];
          return (
            <PrefRow name={label.name} description={label.description} dirty={override() !== undefined} onReset={() => c.setOverride(key, undefined)} resetLabel={label.name}>
              <span data-layout-option={key}>
                <Select value={override() ?? THEME_DEFAULT} options={options()} aria-label={label.name} onChange={(v) => c.setOverride(key, (v === THEME_DEFAULT ? undefined : v) as never)} />
              </span>
            </PrefRow>
          );
        }}
      </For>
      <Show when={c.effectiveLayout().folderColor === 'on'}>
        <Suspense fallback={null}>
          <FolderColorSettings app={props.app} />
        </Suspense>
      </Show>
      <div class="cz-toolbar">
        <Button icon="rotate-ccw" disabled={!hasOverrides()} onClick={() => c.resetLayout()}>Reset layout to theme default</Button>
      </div>
    </div>
  );
}
