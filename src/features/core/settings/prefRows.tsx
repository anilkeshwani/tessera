import { Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { DEFAULT_SETTINGS, type Settings } from '@/core/settings';
import { Icon } from '@/ui/Icon';
import { SettingRow } from '@/ui/primitives/controls';

type Group = 'appearance' | 'editor' | 'files';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A setting row that shows a "reset to default" button while its value differs from the default. */
export function PrefRow(props: { name: JSX.Element; description?: JSX.Element; vertical?: boolean; dirty: boolean; onReset: () => void; resetLabel?: string; children: JSX.Element }) {
  return (
    <SettingRow name={props.name} description={props.description} vertical={props.vertical}>
      <Show when={props.dirty}>
        <button type="button" class="settings-reset" aria-label={`Reset ${props.resetLabel ?? (typeof props.name === 'string' ? props.name : 'setting')} to default`} onClick={props.onReset}>
          <Icon name="rotate-ccw" size={14} />
          <span class="settings-reset-tip" aria-hidden="true">Reset to default</span>
        </button>
      </Show>
      {props.children}
    </SettingRow>
  );
}

/** Dirty and reset helpers for stored settings and free-form `data` entries. */
export function prefs(app: App) {
  const s = app.settings;
  const def = <G extends Group, K extends keyof Settings[G]>(g: G, k: K, fallback?: Settings[G][K]) => (DEFAULT_SETTINGS[g][k] ?? fallback) as Settings[G][K];
  return {
    dirty: <G extends Group, K extends keyof Settings[G]>(g: G, k: K, fallback?: Settings[G][K]) => !same(s.store[g][k] ?? fallback, def(g, k, fallback)),
    reset: <G extends Group, K extends keyof Settings[G]>(g: G, k: K, fallback?: Settings[G][K]) => () => (s.set as (...a: unknown[]) => void)(g, k, structuredClone(def(g, k, fallback))),
    dataDirty: (key: string, fallback: unknown) => !same(s.data(key, fallback), fallback),
    dataReset: (key: string, fallback: unknown) => () => s.setData(key, fallback),
  };
}

/** A `PrefRow` bound to one stored setting. `fallback` stands in for defaults left out of `DEFAULT_SETTINGS`. */
export function Pref<G extends Group, K extends keyof Settings[G]>(props: {
  app: App;
  group: G;
  key: K;
  fallback?: Settings[G][K];
  name: string;
  description?: JSX.Element;
  vertical?: boolean;
  children: JSX.Element;
}) {
  const p = prefs(props.app);
  return (
    <PrefRow name={props.name} description={props.description} vertical={props.vertical} dirty={p.dirty(props.group, props.key, props.fallback)} onReset={p.reset(props.group, props.key, props.fallback)}>
      {props.children}
    </PrefRow>
  );
}
