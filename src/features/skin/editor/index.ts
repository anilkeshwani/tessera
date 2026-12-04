import type { App } from '@/core/app';
import { LAYOUT_OPTIONS, watchLayout, type LayoutKey } from '@/core/skin/layout';

/** An option's behavior module: `install` turns it on and returns the function that turns it off. */
interface OptionModule {
  install(app: App): () => void;
}

/**
 * Loads an option's module the first time the option leaves its default value, installs it while
 * the option is on and disposes it when the option returns to its default.
 */
function lazyOption(app: App, key: LayoutKey, load: () => Promise<OptionModule>): () => void {
  let off: (() => void) | null = null;
  let want = false;
  let disposed = false;
  const stopWatching = watchLayout(key, (value) => {
    want = value !== LAYOUT_OPTIONS[key][0];
    if (!want) {
      off?.();
      off = null;
      return;
    }
    if (off) return;
    void load().then(
      (mod) => {
        if (disposed || !want || off) return;
        off = mod.install(app);
      },
      (err) => console.warn(`skin option ${key} could not load`, err),
    );
  });
  return () => {
    disposed = true;
    stopWatching();
    off?.();
    off = null;
  };
}

/** The editor surface of the skin layout options: margin notes, recede and rulers. */
export function installEditorSkin(app: App): () => void {
  const offs = [
    lazyOption(app, 'margin', () => import('./margin')),
    lazyOption(app, 'recede', () => import('./recede')),
    lazyOption(app, 'rulers', () => import('./rulers')),
  ];
  return () => {
    for (const off of offs) off();
  };
}
