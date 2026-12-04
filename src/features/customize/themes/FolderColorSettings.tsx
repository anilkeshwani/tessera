import { createMemo, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { GLAZE_COUNT } from '@/features/skin/panes/glaze';
import { glazeAssignments, glazePins, pinGlaze, useFolderColors } from '@/features/skin/panes/folderColorState';
import { Icon } from '@/ui/Icon';

/** Names of the nine folder colors, in the order of `--glaze-1` to `--glaze-9`. */
export const GLAZE_NAMES = ['Cobalt', 'Celadon', 'Verdigris', 'Ochre', 'Oxblood', 'Aubergine', 'Slate', 'Rose', 'Sienna'] as const;

/**
 * Top-level folders with their color and a select to change each. A change pins the folder to
 * that color; "Automatic" removes the pin so the folder takes the next free color again.
 */
export default function FolderColorSettings(props: { app: App }) {
  useFolderColors(props.app);
  const folders = createMemo(() => Object.keys(glazeAssignments()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
  return (
    <div class="setting-row is-vertical cz-folder-colors" data-testid="folder-colors">
      <div class="setting-row-info">
        <div class="setting-row-name">Colors by folder</div>
        <div class="setting-row-desc">The color of each top-level folder. It follows the folder's notes into tabs, lists and the graph.</div>
      </div>
      <div class="setting-row-control">
        <Show when={folders().length} fallback={<p class="settings-muted cz-folder-empty">No folders yet. Create a top-level folder to give it a color.</p>}>
          <ul class="cz-folder-list">
            <For each={folders()}>
              {(folder) => {
                const index = () => glazeAssignments()[folder] ?? 1;
                const pinned = () => glazePins()[folder] !== undefined;
                return (
                  <li class="cz-folder-item" data-folder={folder}>
                    <span class="cz-folder-dot" style={{ background: `var(--glaze-${index()})` }} aria-hidden="true" />
                    <span class="cz-folder-name">{folder}</span>
                    <span class="select-wrap">
                      <select
                        class="select"
                        aria-label={`Color of ${folder}`}
                        value={String(index())}
                        onChange={(e) => pinGlaze(props.app, folder, Number(e.currentTarget.value))}
                      >
                        <For each={GLAZE_NAMES.slice(0, GLAZE_COUNT)}>
                          {(name, i) => <option value={String(i() + 1)} selected={i() + 1 === index()}>{name}</option>}
                        </For>
                      </select>
                      <Icon name="chevrons-up-down" size={14} class="select-chevron" />
                    </span>
                    <button type="button" class="settings-reset cz-folder-reset" disabled={!pinned()} aria-label={`Use an automatic color for ${folder}`} title="Automatic color" onClick={() => pinGlaze(props.app, folder, 0)}>
                      <Icon name="rotate-ccw" size={14} />
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  );
}
