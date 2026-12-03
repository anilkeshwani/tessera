import { Show } from 'solid-js';
import type { Feature } from '@/core/app';
import { wsOf } from '@/ui/shell/leafMenu';
import { commandPaletteFeature } from './commandPalette';
import { coreCommandsFeature } from './coreCommands';
import { fileExplorerFeature } from './fileExplorer';
import { keybindingsFeature } from './keybindings';
import { quickSwitcherFeature } from './quickSwitcher';
import { settingsFeature } from './settings';
import { viewersFeature } from './viewers';

/** Status bar entry that shows the initial indexing pass, then hides. */
const indexStatusFeature: Feature = {
  id: 'index-status',
  name: 'Index status',
  description: 'Shows indexing progress in the status bar.',
  core: true,
  setup(app) {
    const [progress] = wsOf(app).indexProgress;
    return app.workspace.registerStatusBarItem({
      id: 'index-status',
      order: 0,
      component: () => (
        <Show when={progress()}>
          {(p) => (
            <span class="status-index" title="Building the note index">
              <span class="status-spinner" />
              <Show when={p().total > 0} fallback="Indexing">
                Indexing {p().done.toLocaleString()} of {p().total.toLocaleString()}
              </Show>
            </span>
          )}
        </Show>
      ),
    });
  },
};

/** Features that make up the application shell. Always on. */
export const CORE_FEATURES: Feature[] = [
  viewersFeature,
  settingsFeature,
  coreCommandsFeature,
  fileExplorerFeature,
  quickSwitcherFeature,
  commandPaletteFeature,
  keybindingsFeature,
  indexStatusFeature,
];
