/**
 * Layout options: the Tessera-only half of a skin. A theme's CSS sets tokens and works anywhere
 * Obsidian-style variables do; layout options switch structure and behavior the app already knows how
 * to render. Every option works with every theme, and the first value of each is the look without it.
 *
 * The effective layout is written to `<html>` as `data-layout-<kebab-key>` attributes. Stylesheets
 * select on them, and behavior modules read them through `layoutValue` and `watchLayout`.
 */
export const LAYOUT_OPTIONS = {
  /** The icon strip at the window's left edge. 'hidden' moves its actions into the sidebar header. */
  ribbon: ['show', 'hidden'],
  /** 'notes' sets footnotes, properties and citations in a column beside the text. */
  margin: ['off', 'notes'],
  /** 'concordance' aligns the matched term of every search hit in one column. */
  searchResults: ['snippets', 'concordance'],
  /** 'on' fades everything but the page while the user types. */
  recede: ['off', 'on'],
  /** 'index' sets the command palette like a book index, with leaders to the shortcut. */
  palette: ['list', 'index'],
  /** 'on' marks the element with keyboard focus with a small square, and the selection of unfocused panes with a hollow one. */
  focusTile: ['off', 'on'],
  /** 'readout' turns the status bar into a band of live figures: cursor, counts, save age, key-to-paint latency. */
  statusBar: ['standard', 'readout'],
  /** 'on' shows each control's shortcut as a keycap while the Command key is held. */
  keyLegends: ['off', 'on'],
  /** 'on' adds a character scale above the note and a heading ruler at its right edge. */
  rulers: ['off', 'on'],
  /** 'on' gives each top-level folder a color that follows its notes into tabs, lists, Git changes and the graph. */
  folderColor: ['off', 'on'],
  /** 'ring' draws hollow circles sized by link count. */
  graphNodes: ['circle', 'square', 'ring'],
  /** 'on' adds the graph's web/mosaic toggle, which settles the layout into folder patches. */
  graphMosaic: ['off', 'on'],
  /** 'on' draws range rings around the current note in the local graph. */
  graphRings: ['off', 'on'],
  /** 'cards' groups diff hunks into cards titled by the nearest Markdown heading. */
  diffHunks: ['plain', 'cards'],
  /** 'console' splits the start screen into a gridded brand half with a readout row and a column of vaults and actions. */
  startScreen: ['standard', 'title-page', 'mosaic', 'console'],
  /** 'sidebar' makes the sidebar translucent over the desktop (macOS app only). */
  vibrancy: ['off', 'sidebar'],
} as const;

export type LayoutKey = keyof typeof LAYOUT_OPTIONS;
export type LayoutValue<K extends LayoutKey> = (typeof LAYOUT_OPTIONS)[K][number];
export type SkinLayout = { [K in LayoutKey]: LayoutValue<K> };

export const LAYOUT_KEYS = Object.keys(LAYOUT_OPTIONS) as LayoutKey[];

export const LAYOUT_CHANGE_EVENT = 'tessera:layout-change';

/** Every option at its first value: the app without any skin layout. */
export function defaultLayout(): SkinLayout {
  const out = {} as Record<LayoutKey, string>;
  for (const k of LAYOUT_KEYS) out[k] = LAYOUT_OPTIONS[k][0];
  return out as SkinLayout;
}

/**
 * Reads a layout block from untrusted input (a vault theme's manifest, saved settings). Only known
 * keys with known values survive, so nothing from the input reaches the DOM as a free string.
 */
export function parseLayout(raw: unknown): Partial<SkinLayout> {
  const out: Partial<Record<LayoutKey, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out as Partial<SkinLayout>;
  for (const k of LAYOUT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string' && (LAYOUT_OPTIONS[k] as readonly string[]).includes(v)) out[k] = v;
  }
  return out as Partial<SkinLayout>;
}

/** Later layers win: defaults, then the theme's layout, then the user's overrides. */
export function mergeLayout(...layers: (Partial<SkinLayout> | null | undefined)[]): SkinLayout {
  const out = defaultLayout() as Record<LayoutKey, string>;
  for (const layer of layers) {
    const clean = parseLayout(layer) as Partial<Record<LayoutKey, string>>;
    for (const k of LAYOUT_KEYS) if (clean[k] !== undefined) out[k] = clean[k]!;
  }
  return out as SkinLayout;
}

/** `searchResults` -> `layoutSearchResults`, the `dataset` name of `data-layout-search-results`. */
function datasetName(key: LayoutKey): string {
  return 'layout' + key[0].toUpperCase() + key.slice(1);
}

/** Writes the layout to the root element and announces the keys that changed. */
export function applyLayout(layout: SkinLayout, root: HTMLElement = document.documentElement): void {
  const changed: LayoutKey[] = [];
  for (const k of LAYOUT_KEYS) {
    const name = datasetName(k);
    const isDefault = layout[k] === LAYOUT_OPTIONS[k][0];
    const next = isDefault ? undefined : layout[k];
    if (root.dataset[name] === next) continue;
    // A default value leaves no attribute, so stylesheets match only when an option is on.
    if (next === undefined) delete root.dataset[name];
    else root.dataset[name] = next;
    changed.push(k);
  }
  if (changed.length && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LAYOUT_CHANGE_EVENT, { detail: changed }));
}

/** The value in effect for one option. */
export function layoutValue<K extends LayoutKey>(key: K, root: HTMLElement = document.documentElement): LayoutValue<K> {
  const v = root.dataset[datasetName(key)];
  return (v !== undefined && (LAYOUT_OPTIONS[key] as readonly string[]).includes(v) ? v : LAYOUT_OPTIONS[key][0]) as LayoutValue<K>;
}

/** Calls `cb` now and whenever the option changes. Returns the unsubscribe function. */
export function watchLayout<K extends LayoutKey>(key: K, cb: (value: LayoutValue<K>) => void): () => void {
  let last = layoutValue(key);
  cb(last);
  const on = (e: Event) => {
    if (!((e as CustomEvent<LayoutKey[]>).detail ?? []).includes(key)) return;
    const next = layoutValue(key);
    if (next === last) return;
    last = next;
    cb(next);
  };
  window.addEventListener(LAYOUT_CHANGE_EVENT, on);
  return () => window.removeEventListener(LAYOUT_CHANGE_EVENT, on);
}
