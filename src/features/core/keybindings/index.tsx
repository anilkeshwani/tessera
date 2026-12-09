import { createSignal, lazy, onCleanup, Show, Suspense } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { loadFeatureText } from '@/features/lazyFeature';
import type { ChordState } from '@/core/commands';
import { PRESETS, type KeymapPreset } from '@/core/keybindings/presetInfo';
import { SuggestRow } from '../suggestRows';

export const KEYBINDINGS_VIEW = 'keybindings';
export type KeybindingsMode = 'table' | 'json' | 'cheatsheet';

const KeybindingsView = lazy(() => Promise.all([import('./KeybindingsView'), loadFeatureText()]).then(([m]) => m));

/** Opens the shortcut editor tab, or switches the open one to `mode`. */
export function openKeybindings(app: App, mode: KeybindingsMode = 'table'): void {
  app.workspace.openView(KEYBINDINGS_VIEW, { state: { mode } });
}

export function choosePreset(app: App): void {
  app.ui.suggest<(typeof PRESETS)[number]>({
    placeholder: 'Select a keymap preset',
    items: (q) => PRESETS.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase())),
    render: (p) => <SuggestRow icon={app.settings.store.keymapPreset === p.id ? 'check' : 'keyboard'} title={p.name} note={p.description} />,
    onChoose: (p) => app.settings.set('keymapPreset', p.id as KeymapPreset),
  });
}

/** Status bar hint while a chord waits for its second key, and after one that matched nothing. */
function ChordStatus(props: { app: App }) {
  const [state, setState] = createSignal<ChordState | null>(null);
  onCleanup(props.app.commands.on('chord', setState));
  return (
    <Show when={state()}>
      {(s) => (
        <span class="kb-chord-status" classList={{ 'is-failed': !!s().failed }} role="status" aria-live="polite">
          {s().message}
        </span>
      )}
    </Show>
  );
}

export const keybindingsFeature: Feature = {
  id: 'keybindings',
  name: 'Keyboard shortcuts',
  core: true,
  setup(app) {
    const offs = [
      app.workspace.registerView({
        type: KEYBINDINGS_VIEW,
        icon: 'keyboard',
        title: (s) => (s.state?.mode === 'cheatsheet' ? 'Keyboard shortcuts cheat sheet' : 'Keyboard shortcuts'),
        component: (props) => (
          <Suspense fallback={<div class="kb-loading" />}>
            <KeybindingsView app={app} leaf={props.leaf} />
          </Suspense>
        ),
      }),
      app.workspace.registerStatusBarItem({ id: 'chord-status', order: -10, component: () => <ChordStatus app={app} /> }),
      app.commands.register({ id: 'app:open-hotkeys', name: 'Open keyboard shortcuts', icon: 'keyboard', run: () => openKeybindings(app) }),
      app.commands.register({ id: 'app:open-hotkeys-json', name: 'Open keyboard shortcuts (JSON)', icon: 'file-json', run: () => openKeybindings(app, 'json') }),
      app.commands.register({ id: 'app:print-keyboard-cheat-sheet', name: 'Show keyboard shortcuts cheat sheet', icon: 'printer', run: () => openKeybindings(app, 'cheatsheet') }),
      app.commands.register({ id: 'app:select-keymap-preset', name: 'Select keymap preset', icon: 'keyboard', run: () => choosePreset(app) }),
      app.commands.register({
        id: 'app:import-obsidian-hotkeys',
        name: 'Import hotkeys from Obsidian',
        icon: 'download',
        run: () => void import('./obsidianHotkeys').then((m) => m.importObsidianHotkeys(app)),
      }),
    ];
    return () => offs.forEach((o) => o());
  },
};
