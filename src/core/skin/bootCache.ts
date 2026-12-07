/**
 * The last effective layout of each vault, kept in localStorage so a launch paints with it before
 * the theme controller has loaded. Only closed-enum layout values are cached, never stylesheets. The inline script in `index.html` applies
 * the last layout before the first paint (the start screen reads it); the themes feature applies the
 * opened vault's own.
 * The controller overwrites both with the real values a moment later.
 */
export const LAYOUT_CACHE_KEY = 'tessera:layout';
/** The last effective layout of any vault: what the start screen and the next launch paint with. */
export const LAYOUT_LAST_KEY = 'tessera:layout:last';
/** Stylesheets cached by an earlier version. Stylesheets are no longer cached: they would skip the sanitizer. */
const OLD_THEME_PREFIX = 'tessera:theme:';
const MAX_VAULTS = 20;
/** Id of the last active built-in theme, so the start screen can wear its colors and fonts. */
export const LAST_THEME_KEY = 'tessera:last-theme';
export const START_THEME_ID = 'tessera-start-theme';

// The same patterns as the inline script: nothing else can reach a `data-` attribute from here.
// `ribbon` was a layout option before the ribbon became the same in every skin; caches from then still hold it.
const SAFE_KEY = /^(?!ribbon$)[a-z][a-zA-Z]{1,30}$/;
const SAFE_VALUE = /^[a-z][a-z-]{0,30}$/;

interface LayoutCache {
  vaults?: Record<string, Record<string, string>>;
}

/** A vault's key in the cache; the prefix keeps a vault id like `__proto__` an ordinary key. */
const slot = (vaultId: string) => `id:${vaultId}`;

/**
 * A stable id for the open vault, or null when the file system has none. Names are not unique (two
 * folders can share one), so a vault without an id gets no per-vault cache. Only the Electron file
 * system exposes its registry id today, as `src/features/git/store.ts` also reads it.
 */
export function vaultCacheId(fs: unknown): string | null {
  const f = fs as { kind?: unknown; vault?: { id?: unknown } } | null;
  const id = f?.vault?.id;
  return typeof f?.kind === 'string' && typeof id === 'string' && id ? `${f.kind}:${id}` : null;
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Full or unavailable storage only costs the early paint.
  }
}

/** Replaces the `data-layout-*` attributes with the vault's cached layout and announces the swap. */
export function applyCachedLayout(vault: string | null, root: HTMLElement = document.documentElement): void {
  if (vault === null) return;
  const vaults = read<LayoutCache>(LAYOUT_CACHE_KEY)?.vaults;
  const id = slot(vault);
  const layout = vaults && Object.prototype.hasOwnProperty.call(vaults, id) ? vaults[id] : null;
  const ds = root.dataset;
  const before = JSON.stringify(ds);
  const touched = new Set<string>();
  for (const k of Object.keys(ds)) if (/^layout[A-Z]/.test(k)) (delete ds[k], touched.add(k));
  if (layout && typeof layout === 'object') {
    for (const [k, v] of Object.entries(layout)) {
      if (SAFE_KEY.test(k) && typeof v === 'string' && SAFE_VALUE.test(v)) touched.add((ds['layout' + k[0].toUpperCase() + k.slice(1)] = v, 'layout' + k[0].toUpperCase() + k.slice(1)));
    }
  }
  // Watchers outside the app (the start screen) must hear about the swap; the controller's later applyLayout may find nothing left to change.
  if (JSON.stringify(ds) !== before) window.dispatchEvent(new CustomEvent('tessera:layout-change', { detail: [...touched].map((k) => k[6].toLowerCase() + k.slice(7)) }));
}

/** Stores the non-default options of a vault's effective layout, for that vault and as the last layout. */
export function cacheLayout(vault: string | null, layout: Record<string, string>): void {
  write(LAYOUT_LAST_KEY, layout);
  forgetOldEntries();
  if (vault === null) return;
  const cache = read<LayoutCache>(LAYOUT_CACHE_KEY) ?? {};
  const vaults: Record<string, Record<string, string>> = {};
  // Entries keyed by vault name (earlier versions) are dropped: a name can belong to two vaults.
  if (cache.vaults && typeof cache.vaults === 'object') for (const [k, v] of Object.entries(cache.vaults)) if (k.startsWith('id:')) vaults[k] = v;
  const id = slot(vault);
  delete vaults[id];
  vaults[id] = layout;
  const names = Object.keys(vaults);
  for (const old of names.slice(0, Math.max(0, names.length - MAX_VAULTS))) delete vaults[old];
  write(LAYOUT_CACHE_KEY, { vaults });
}

function forgetOldEntries(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(OLD_THEME_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // Unavailable storage has nothing to forget.
  }
}

/**
 * Remembers which built-in theme was active, by id only. A theme from a vault or the Obsidian
 * config uses the same picker palette as Vanilla.
 */
export function cacheLastTheme(themeKey: string): void {
  const id = themeKey.startsWith('builtin:') ? themeKey.slice('builtin:'.length) : null;
  write(LAST_THEME_KEY, id && /^[a-z0-9-]{1,40}$/.test(id) ? id : 'vanilla');
}

/** The remembered built-in theme id, or null when none is stored or the catalog does not know it. */
export function readLastBuiltinTheme(isBuiltin: (id: string) => boolean): string | null {
  const id = read<unknown>(LAST_THEME_KEY);
  return typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id) && isBuiltin(id) ? id : null;
}
