import type { Extension } from '@codemirror/state';

/**
 * Lazy loading and surface rules for Vim key bindings. The Vim package is not bundled yet
 * (see docs/VIM_MODE.md), so the default backend reports itself unavailable; nothing here is
 * imported by the startup path.
 */

/** What a loaded Vim package provides to the editor. */
export interface VimBackend {
  /** The CodeMirror extension that turns on modal editing; goes first in the editor's extensions. */
  extension(): Extension;
}

export type VimImporter = () => Promise<VimBackend>;

export type VimLoadResult =
  | { status: 'ready'; backend: VimBackend }
  | { status: 'unavailable'; reason: string };

/** Every kind of CodeMirror editor in the app. */
export type EditorSurface = 'live' | 'source' | 'embed' | 'visual' | 'table-cell' | 'single-line';

const VIM_SURFACES: ReadonlySet<EditorSurface> = new Set(['live', 'source', 'embed']);

/** Whether Vim key bindings apply to an editor surface. Visual mode, table cells and single-line inputs stay excluded. */
export function vimAppliesTo(surface: EditorSurface): boolean {
  return VIM_SURFACES.has(surface);
}

export class VimUnavailableError extends Error {}

const defaultImporter: VimImporter = () => import('./vimBackend').then((m) => m.createVimBackend());

/** Imports the backend once on first `load()` and caches the outcome, so editors opened later reuse it. */
export function createVimLoader(importer: VimImporter = defaultImporter): { load(): Promise<VimLoadResult>; loaded(): boolean } {
  let pending: Promise<VimLoadResult> | undefined;
  return {
    load() {
      pending ??= importer().then(
        (backend): VimLoadResult => ({ status: 'ready', backend }),
        (err: unknown): VimLoadResult => ({ status: 'unavailable', reason: err instanceof Error ? err.message : String(err) }),
      );
      return pending;
    },
    loaded: () => pending !== undefined,
  };
}

/** The payload of the Vim package's mode change event. */
export interface VimModeChange {
  mode: string;
  subMode?: string;
}

/** The status bar text for a Vim mode, such as `NORMAL`, `VISUAL LINE` or `NORMAL d2`. */
export function formatVimStatus(change: VimModeChange, pendingKeys = ''): string {
  const mode = change.mode.toUpperCase();
  const sub = change.mode === 'visual' && (change.subMode === 'linewise' || change.subMode === 'blockwise')
    ? (change.subMode === 'linewise' ? ' LINE' : ' BLOCK')
    : '';
  const keys = pendingKeys.trim();
  return keys ? `${mode}${sub} ${keys}` : `${mode}${sub}`;
}
