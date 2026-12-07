import type { App } from '@/core/app';
import { LAYOUT_KEYS, LAYOUT_OPTIONS, layoutValue } from '@/core/skin/layout';

type SkinModule = Record<string, unknown>;

/**
 * The behavior halves of the layout options, one lazy chunk per surface. A glob instead of plain
 * dynamic imports, so a surface that does not exist yet costs nothing and breaks nothing.
 */
const SURFACES = import.meta.glob<SkinModule>(['./editor/index.ts', './editor/index.tsx', './shell/index.ts', './shell/index.tsx', './panes/index.ts', './panes/index.tsx']);

const INSTALLERS: [surface: string, fn: string][] = [['editor', 'installEditorSkin'], ['shell', 'installShellSkin'], ['panes', 'installPanesSkin']];

const installed = new WeakMap<App, Promise<() => void>>();

async function installAll(app: App): Promise<() => void> {
  const disposers: (() => void)[] = [];
  await Promise.all(
    INSTALLERS.map(async ([surface, fn]) => {
      const load = SURFACES[`./${surface}/index.ts`] ?? SURFACES[`./${surface}/index.tsx`];
      if (!load) return;
      try {
        const mod = await load();
        const install = mod[fn];
        if (typeof install !== 'function') throw new Error(`${fn} is not exported`);
        const dispose = (install as (a: App) => unknown)(app);
        if (typeof dispose === 'function') disposers.push(dispose as () => void);
      } catch (err) {
        // One surface failing must not keep the others from working.
        console.warn(`skin ${surface} module could not be installed`, err);
      }
    }),
  );
  return () => {
    for (const d of disposers.splice(0)) {
      try {
        d();
      } catch (err) {
        console.warn('skin module dispose failed', err);
      }
    }
  };
}

/** True when any layout option on `<html>` is away from its default. */
export function anyLayoutOn(root: HTMLElement = document.documentElement): boolean {
  return LAYOUT_KEYS.some((k) => layoutValue(k, root) !== LAYOUT_OPTIONS[k][0]);
}

/**
 * Loads and installs the skin behavior modules the first time any option is on. Later calls are
 * free: each module watches its own options through `watchLayout`.
 */
export function ensureSkinModules(app: App): void {
  if (installed.has(app) || (!document.documentElement.hasAttribute('data-theme-mosaic') && !anyLayoutOn())) return;
  installed.set(app, installAll(app));
}

/** Disposes the installed modules of an app, for example when its vault closes. */
export async function disposeSkinModules(app: App): Promise<void> {
  const p = installed.get(app);
  if (!p) return;
  installed.delete(app);
  (await p)();
}
