import { batch, createRoot, createSignal } from 'solid-js';
import { reconcile } from 'solid-js/store';
import type { App } from '@/core/app';
import { watchLayout } from '@/core/skin/layout';
import { assignFolderColors, folderColorIndex, parsePins, topFolder, type GlazePins } from './glaze';
import './panes.css';
import './propertiesAndTags.css';

/** Settings key under `.tessera/settings.json` that holds the pinned folder colors. */
export const PINS_KEY = 'folder-colors';

const state = createRoot(() => {
  const [enabled, setEnabled] = createSignal(false);
  const [pins, setPins] = createSignal<GlazePins>({});
  const [assignments, setAssignments] = createSignal<GlazePins>({});
  return { enabled, setEnabled, pins, setPins, assignments, setAssignments };
});

let watching = false;
let boundApp: App | null = null;
let subscriptions: (() => void)[] = [];

/**
 * Starts following the `folderColor` option and the saved pins. Safe to call from every surface
 * that shows glazes; only the first call subscribes.
 */
export function useFolderColors(app?: App): void {
  if (app && app !== boundApp) {
    for (const off of subscriptions) off();
    boundApp = app;
    let folders = new Set<string>();
    const rebuild = () => state.setAssignments(assignFolderColors(folders, state.pins()));
    const reload = () => {
      folders = new Set(app.vault.childrenOf('').filter((entry) => entry.isFolder).map((entry) => entry.path));
      rebuild();
    };
    const readPins = () => {
      const next = parsePins(app.settings.data(PINS_KEY, {}));
      const current = state.pins();
      if (Object.keys(next).length === Object.keys(current).length && Object.keys(next).every((key) => next[key] === current[key])) return;
      batch(() => {
        state.setPins(next);
        rebuild();
      });
    };
    batch(() => {
      state.setPins(parsePins(app.settings.data(PINS_KEY, {})));
      reload();
    });
    subscriptions = [
      app.settings.onChange(readPins),
      app.vault.on('loaded', reload),
      app.vault.on('create', (entry) => {
        // External file creation can introduce a parent without a separate folder event.
        const top = topFolder(entry.path, entry.isFolder);
        if (top && !folders.has(top)) {
          folders.add(top);
          rebuild();
        }
      }),
      app.vault.on('delete', (entry) => {
        if (entry.isFolder && folders.delete(entry.path)) rebuild();
      }),
      app.vault.on('rename', (entry, old) => {
        if (!entry.isFolder || (old.includes('/') && entry.path.includes('/'))) return;
        batch(() => {
          folders.delete(old);
          if (!entry.path.includes('/')) folders.add(entry.path);
          if (!old.includes('/') && !entry.path.includes('/')) renamePin(app, old, entry.path);
          rebuild();
        });
      }),
    ];
  }
  if (watching || typeof document === 'undefined') return;
  watching = true;
  watchLayout('folderColor', (v) => state.setEnabled(v === 'on'));
}

export const folderColorsOn = state.enabled;
export const glazePins = state.pins;
export const glazeAssignments = state.assignments;

export function releaseFolderColors(app: App): void {
  if (app !== boundApp) return;
  for (const off of subscriptions) off();
  subscriptions = [];
  boundApp = null;
  batch(() => {
    state.setPins({});
    state.setAssignments({});
  });
}

/** Glaze index for a path while the option is on, else 0. Reactive inside Solid scopes. */
export function glazeOf(path: string, isFolder = false): number {
  useFolderColors();
  return state.enabled() ? folderColorIndex(path, state.assignments(), isFolder) : 0;
}

/** Pins a folder to a glaze, or clears its pin with 0. */
export function pinGlaze(app: App, folder: string, index: number): void {
  useFolderColors(app);
  const next = { ...state.pins() };
  if (index >= 1) next[folder] = index;
  else delete next[folder];
  // Replace the map so clearing a pin also removes its saved key.
  app.settings.set('data', PINS_KEY, reconcile(next));
}

/** Keeps pins with their folder across a rename of a top-level folder. */
export function renamePin(app: App, from: string, to: string): void {
  const cur = state.pins();
  if (!(from in cur)) return;
  const next = { ...cur, [to]: cur[from] };
  delete next[from];
  app.settings.set('data', PINS_KEY, reconcile(next));
}
