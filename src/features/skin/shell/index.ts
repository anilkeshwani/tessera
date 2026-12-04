import type { App } from '@/core/app';
import { LAYOUT_OPTIONS, watchLayout, type LayoutKey } from '@/core/skin/layout';
import { getVaultHost } from '@/platform/host';

type Installer = (app: App, value: string) => () => void;

/**
 * Behavior modules for the shell's layout options, loaded the first time their option leaves its
 * default. Options that are pure CSS (palette, startScreen title-page) have none. The stylesheets
 * load with the startup CSS through `skin_shell.css`, so nothing flashes before a module arrives.
 */
const MODULES: Partial<Record<LayoutKey, (app: App) => Promise<Installer>>> = {
  ribbon: () => import('./ribbonMode').then((m) => m.installRibbonMode),
  statusBar: () => import('./readout').then((m) => m.installReadout),
  keyLegends: () => import('./keyLegends').then((m) => m.installKeyLegends),
  focusTile: () => import('./focusTile').then((m) => () => m.installFocusTile()),
  vibrancy: () => import('./vibrancy').then((m) => () => m.installVibrancy()),
  // Writes the per-vault summary the mosaic start screen draws; see `vaultMosaic.ts`.
  startScreen: async (app) => {
    const m = await import('./vaultMosaic');
    // Electron's startup URL can still name a vault that this window has closed.
    const native = app.fs as typeof app.fs & { vault?: { id?: unknown } };
    const id = app.fs.kind === 'electron'
      ? (typeof native.vault?.id === 'string' ? native.vault.id : null)
      : await getVaultHost().lastOpenedId().catch(() => null);
    return (app, value) => m.installVaultSummaryWriter(app, value, id);
  },
};

/** Starts the shell's layout behaviors for one open vault. Returns the function that removes them all. */
export function installShellSkin(app: App): () => void {
  const offs: (() => void)[] = [];
  for (const key of Object.keys(MODULES) as LayoutKey[]) offs.push(watchModule(app, key, MODULES[key]!));
  return () => {
    for (const off of offs.splice(0).reverse()) off();
  };
}

/**
 * Keeps one module running while its option is on. The import is asynchronous, so a value that
 * changes back before it resolves, or a dispose in between, must not leave the module installed.
 */
export function watchModule(app: App, key: LayoutKey, load: (app: App) => Promise<Installer>): () => void {
  let stop: (() => void) | null = null;
  let generation = 0;
  let disposed = false;
  const off = watchLayout(key, (value) => {
    const gen = ++generation;
    stop?.();
    stop = null;
    if (value === LAYOUT_OPTIONS[key][0]) return;
    void load(app).then(
      (install) => {
        if (disposed || gen !== generation) return;
        stop = install(app, value);
      },
      (err) => console.error(`layout option ${key} failed to load`, err),
    );
  });
  return () => {
    disposed = true;
    off();
    stop?.();
    stop = null;
  };
}
