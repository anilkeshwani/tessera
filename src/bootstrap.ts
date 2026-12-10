import { createEffect, createRoot, createSignal } from 'solid-js';
import { reconcile } from 'solid-js/store';
import type { App, Feature } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { createContext } from '@/core/keybindings/context';
import type { KeybindingsFile } from '@/core/keybindings/file';
import type { KeymapPreset } from '@/core/keybindings/presetInfo';
import type { KeybindingRule } from '@/core/keybindings/engine';
import { createFileManager } from '@/core/fileManager';
import type { FileManager } from '@/core/files';
import type { VaultFS } from '@/core/fs/VaultFS';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { createSearchEngine } from '@/core/search';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { MOSAIC_THEME } from '@/core/skin/mosaic';
import { Vault } from '@/core/vault';
import { FEATURES } from '@/features';
import { themeControllerReady } from '@/features/customize/themes';
import { platform } from '@/platform/platform';
import { applyAppearance } from '@/ui/appearance';
import { UiImpl } from '@/ui/primitives/ui';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

declare const __SHELL__: 'web' | 'electron' | 'capacitor';

declare global {
  interface Window {
    __tessera?: App;
  }
}

// Resolves to an empty object while src/editor has no index module yet.
const editorModules = import.meta.glob<{ markdownFeature?: Feature }>('./editor/index.ts');

/** Phone layout: narrow viewport, or a touch device with a phone-sized screen. */
export function mobileQuery(): boolean {
  if (window.matchMedia('(max-width: 700px)').matches) return true;
  return platform.isMobileDevice && Math.min(screen.width, screen.height) < 600;
}

/** Startup stage marks, read by tests/e2e/perf_large_vault.spec.ts through the Performance API. */
export function mark(stage: string): void {
  performance.mark(`tessera:${stage}`);
}

/** The service, or undefined after a warning when it cannot be built. The stand-ins load only on that path. */
function guard<T>(what: string, make: () => T): T | undefined {
  try {
    return make();
  } catch (err) {
    console.warn(`${what} is unavailable, using a fallback:`, (err as Error).message);
    return undefined;
  }
}

const fallbacks = () => import('@/ui/fallbacks');

export function isFeatureEnabled(app: App, f: Feature): boolean {
  if (f.core) return true;
  return app.settings.store.features[f.id] ?? f.defaultOn ?? true;
}

const teardowns = new WeakMap<App, () => Promise<void>>();

/**
 * Opens a vault: builds every service, sets up enabled features and restores the layout.
 * `onShell` runs once the features are set up, before the editor chunk and the saved layout
 * load, so the shell can paint early; tabs appear when the layout is restored.
 */
export async function createApp(fs: VaultFS, opts: { ui?: UiImpl; onShell?: (app: App) => void } = {}): Promise<App> {
  // Fetch the editor chunk while settings and the file list load.
  const editorLoader = editorModules['./editor/index.ts'];
  const editorPromise = editorLoader
    ? editorLoader().then(
        (m) => m.markdownFeature,
        (err) => {
          console.error('editor module failed to load', err);
          return undefined;
        },
      )
    : Promise.resolve(undefined);
  const settings = new SettingsStore(fs);
  await settings.load();
  mark('settings');
  const themeName = settings.store.appearance.themeName;
  if (themeName && themeName !== MOSAIC_THEME) void import('@/features/customize/themes/controller').then((m) => m.preloadTheme(themeName)).catch(() => {});
  const vault = new Vault(fs);
  const commands = new CommandRegistry();
  const ui = opts.ui ?? new UiImpl();
  const workspace = new WorkspaceImpl(mobileQuery);
  ui.isMobile = workspace.isMobile;

  const metadata: MetadataCache = guard('Metadata index', () => createMetadataCache(vault, settings)) ?? (await fallbacks()).fallbackMetadata(vault);
  const search: SearchEngine = guard('Search engine', () => createSearchEngine(vault, metadata, settings)) ?? (await fallbacks()).fallbackSearch(vault);
  const [titles, setTitles] = createSignal<import('@/core/displayTitles').DisplayTitles>();
  const app: App = { fs, vault, metadata, search, files: null as unknown as FileManager, commands, settings, workspace, ui, platform, titles: { get: titles, set: setTitles } };
  app.files = guard('File manager', () => createFileManager(app)) ?? (await fallbacks()).fallbackFileManager(vault, settings, ui);
  workspace.app = app;
  commands.setContextProvider((target) =>
    createContext(commands.os, target, {
      modalOpen: () => ui.hasModal(),
      sidebarVisible: (side) => workspace.sidebarOpen(side),
      activeViewType: () => workspace.activeLeaf()?.viewState().type ?? null,
      editorHasSelection: () => {
        const ed = workspace.activeEditor();
        return !!ed && ed.cm.state.selection.ranges.some((r) => !r.empty);
      },
      zenMode: () => document.body.classList.contains('is-zen'),
    }),
  );
  const { file: keybindingsFile, presetRules } = await loadKeybindings(app);

  await vault.load();
  mark('vault-listed');
  workspace.attachVault();

  const disposers: (() => void)[] = [];
  let disposeRoot = () => {};
  createRoot((dispose) => {
    disposeRoot = dispose;
    applyAppearance(settings);
    createEffect(() => commands.setPreset(presetRules(settings.store.keymapPreset), settings.store.keymapPreset));
  });

  const setup = (f: Feature) => {
    try {
      const d = createRoot((dispose) => {
        const td = f.setup(app);
        return () => {
          try {
            td?.();
          } finally {
            dispose();
          }
        };
      });
      disposers.push(d);
    } catch (err) {
      console.error(`feature "${f.id}" failed to start`, err);
      ui.notice(`${f.name} failed to start: ${(err as Error).message}`, { kind: 'error' });
    }
  };

  for (const f of FEATURES) if (isFeatureEnabled(app, f)) setup(f);
  mark('features');
  // Global keybindings. Capture phase so commands win over focused widgets; the registry leaves
  // plain typing in text fields alone and limits bindings to `modalOpen` ones while a dialog is up.
  const onKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (ui.menuState()) return;
    commands.handleKeydown(e);
  };
  const onUnload = () => Promise.all([settings.flush(), workspace.flush()]);
  // Registered before the shell mounts, so a failure later in startup can still be torn down.
  teardowns.set(app, async () => {
    window.removeEventListener('keydown', onKeydown, true);
    // Editors with pending writes (diagrams serialize through their frame) finish before the vault goes.
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.allSettled(pending);
    keybindingsFile.dispose();
    commands.setPersister(null);
    if (__SHELL__ !== 'electron') window.removeEventListener('pagehide', onUnload);
    for (const d of disposers.reverse()) {
      try {
        d();
      } catch (err) {
        console.error('feature teardown failed', err);
      }
    }
    await onUnload();
    settings.dispose();
    disposeRoot();
    workspace.dispose();
    try {
      metadata.dispose();
    } catch {
      // A stub may throw; nothing to release then.
    }
    // Without this every reopen leaves a search worker holding the previous vault's text.
    (search as { dispose?: () => void }).dispose?.();
    vault.dispose();
    ui.settingsOpener = null;
    if (window.__tessera === app) delete window.__tessera;
  });

  try {
    opts.onShell?.(app);
  } catch (err) {
    console.error('shell failed to mount early', err);
  }
  // The layout needs the "markdown" view type, so restoring waits for the editor chunk.
  const editorFeature = await editorPromise;
  mark('editor-chunk');
  if (editorFeature && !FEATURES.some((f) => f.id === editorFeature!.id)) setup(editorFeature);
  if (!workspace.viewList().some((v) => v.extensions?.includes('md'))) setup((await import('@/features/core/fallbackMarkdownView')).fallbackMarkdownFeature);

  window.addEventListener('keydown', onKeydown, true);
  if (__SHELL__ === 'electron') disposers.push((await import('@/platform/electronBridge')).installElectronBridge(app));

  if (themeName && themeName !== MOSAIC_THEME) await (await themeControllerReady(app))?.ready;
  await workspace.restore();
  mark('restored');

  // Indexing runs after first paint; the status bar shows progress.
  const [, setProgress] = workspace.indexProgress;
  setTimeout(() => {
    metadata
      .start((p) => setProgress(p.done >= p.total ? null : { ...p }))
      .then(() => {
        mark('index-ready');
        setProgress(null);
      })
      .catch((err) => {
        console.error('indexing failed', err);
        setProgress(null);
      });
  }, 0);

  if (__SHELL__ !== 'electron') window.addEventListener('pagehide', onUnload);

  window.__tessera = app;
  return app;
}

/**
 * Loads `.tessera/keybindings.json` into the registry, migrates the legacy `settings.hotkeys`
 * map into it once, and keeps watching the file for edits made outside the app.
 */
async function loadKeybindings(app: App): Promise<{ file: KeybindingsFile; presetRules: (id: KeymapPreset) => KeybindingRule[] }> {
  const { commands, settings, ui } = app;
  const { DEFAULT_KEYBINDINGS, KeybindingsFile, legacyHotkeysToRules, presetRules } = await import('@/core/keybindings/startup');
  commands.setDefaults(DEFAULT_KEYBINDINGS);
  let warned = '';
  const file = new KeybindingsFile(app.fs, (res) => {
    if (res.ok) {
      commands.setUserRules(res.rules, res.problems);
      warned = '';
      return;
    }
    const msg = `${res.line ? `Line ${res.line}: ` : ''}${res.error}`;
    commands.setFileError(msg);
    if (msg !== warned) ui.notice(`keybindings.json has an error and was not applied. ${msg}`, { kind: 'error', timeout: 8000 });
    warned = msg;
  });
  await file.load();
  const legacy = JSON.parse(JSON.stringify(settings.store.hotkeys ?? {})) as Record<string, string[]>;
  if (Object.keys(legacy).length && !commands.issues().error) {
    const rules = [...commands.userRules(), ...legacyHotkeysToRules(legacy, commands.os)];
    try {
      await file.save(rules);
      commands.setUserRules(rules);
      settings.set('hotkeys', reconcile({}));
    } catch (err) {
      console.error('could not migrate hotkeys to keybindings.json', err);
    }
  }
  commands.setPersister((rules) => file.save(rules));
  file.watch();
  return { file, presetRules };
}

/** Tears down an app made by `createApp`: features, listeners, index, and saves pending state. */
export async function disposeApp(app: App): Promise<void> {
  const t = teardowns.get(app);
  teardowns.delete(app);
  await t?.();
}
