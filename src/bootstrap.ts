import { createEffect, createRoot } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { createFileManager } from '@/core/fileManager';
import type { FileManager } from '@/core/files';
import type { VaultFS } from '@/core/fs/VaultFS';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { createSearchEngine } from '@/core/search';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { FEATURES } from '@/features';
import { fallbackMarkdownFeature } from '@/features/core/fallbackMarkdownView';
import { platform } from '@/platform/platform';
import { applyAppearance } from '@/ui/appearance';
import { fallbackFileManager, fallbackMetadata, fallbackSearch } from '@/ui/fallbacks';
import { UiImpl } from '@/ui/primitives/ui';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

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

function guard<T>(what: string, make: () => T, fallback: () => T): T {
  try {
    return make();
  } catch (err) {
    console.warn(`${what} is unavailable, using a fallback:`, (err as Error).message);
    return fallback();
  }
}

export function isFeatureEnabled(app: App, f: Feature): boolean {
  if (f.core) return true;
  return app.settings.store.features[f.id] ?? f.defaultOn ?? true;
}

const teardowns = new WeakMap<App, () => Promise<void>>();

/** Opens a vault: builds every service, sets up enabled features and restores the layout. */
export async function createApp(fs: VaultFS, opts: { ui?: UiImpl } = {}): Promise<App> {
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
  const vault = new Vault(fs);
  const commands = new CommandRegistry();
  const ui = opts.ui ?? new UiImpl();
  const workspace = new WorkspaceImpl(mobileQuery);
  ui.isMobile = workspace.isMobile;

  const metadata: MetadataCache = guard('Metadata index', () => createMetadataCache(vault, settings), () => fallbackMetadata(vault));
  const search: SearchEngine = guard('Search engine', () => createSearchEngine(vault, metadata, settings), () => fallbackSearch(vault));
  const app: App = { fs, vault, metadata, search, files: null as unknown as FileManager, commands, settings, workspace, ui, platform };
  app.files = guard('File manager', () => createFileManager(app), () => fallbackFileManager(vault, settings, ui));
  workspace.app = app;

  await vault.load();
  workspace.attachVault();

  const disposers: (() => void)[] = [];
  let disposeRoot = () => {};
  createRoot((dispose) => {
    disposeRoot = dispose;
    applyAppearance(settings);
    createEffect(() => commands.setOverrides(JSON.parse(JSON.stringify(settings.store.hotkeys))));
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

  const editorFeature = await editorPromise;
  if (editorFeature && !FEATURES.some((f) => f.id === editorFeature!.id)) setup(editorFeature);
  for (const f of FEATURES) if (isFeatureEnabled(app, f)) setup(f);
  if (!workspace.viewList().some((v) => v.extensions?.includes('md'))) setup(fallbackMarkdownFeature);

  // Global hotkeys. Capture phase so commands win over focused widgets, but plain typing in
  // text fields stays with the field.
  const onKeydown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (ui.hasModal() || ui.menuState()) return;
    const t = e.target as HTMLElement | null;
    const editable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const chord = e.metaKey || e.ctrlKey || e.altKey || /^F\d{1,2}$/.test(e.key);
    if (editable && !chord) return;
    commands.handleKeydown(e);
  };
  window.addEventListener('keydown', onKeydown, true);

  await workspace.restore();

  // Indexing runs after first paint; the status bar shows progress.
  const [, setProgress] = workspace.indexProgress;
  setTimeout(() => {
    metadata
      .start((p) => setProgress(p.done >= p.total ? null : { ...p }))
      .then(() => setProgress(null))
      .catch((err) => {
        console.error('indexing failed', err);
        setProgress(null);
      });
  }, 0);

  const onUnload = () => {
    void settings.flush();
    void workspace.flush();
  };
  window.addEventListener('pagehide', onUnload);

  teardowns.set(app, async () => {
    window.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('pagehide', onUnload);
    for (const d of disposers.reverse()) {
      try {
        d();
      } catch (err) {
        console.error('feature teardown failed', err);
      }
    }
    await Promise.all([settings.flush(), workspace.flush()]);
    disposeRoot();
    workspace.dispose();
    try {
      metadata.dispose();
    } catch {
      // A stub may throw; nothing to release then.
    }
    vault.dispose();
    ui.settingsOpener = null;
    if (window.__tessera === app) delete window.__tessera;
  });

  window.__tessera = app;
  return app;
}

/** Tears down an app made by `createApp`: features, listeners, index, and saves pending state. */
export async function disposeApp(app: App): Promise<void> {
  const t = teardowns.get(app);
  teardowns.delete(app);
  await t?.();
}
