import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { drawioPlugin } from './scripts/vite_drawio_plugin.mjs';

// TESSERA_VERSION labels a build that package.json does not describe, such as a release candidate.
const APP_VERSION: string = process.env.TESSERA_VERSION || JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

// PDF.js support files are fetched by its worker from one folder, so they keep their names. The
// version in the folder name stands in for a content hash.
const PDFJS_ROOT = new URL('./node_modules/pdfjs-dist/', import.meta.url);
const PDFJS_DIR = `pdfjs-${JSON.parse(readFileSync(new URL('package.json', PDFJS_ROOT), 'utf8')).version}`;
function pdfjsAssets(): Plugin {
  // The scripting sandbox (quickjs) is left out: Tessera never runs JavaScript from a PDF.
  const keep = (dir: string, name: string) => !/quickjs|QUICKJS|\.map$|\.d\.ts$/.test(name) && (dir !== 'build' || name === 'pdf.worker.min.mjs');
  return {
    name: 'tessera-pdfjs-assets',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: `assets/lazy/${PDFJS_DIR}/LICENSE`, source: readFileSync(new URL('LICENSE', PDFJS_ROOT)) });
      for (const dir of ['build', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        for (const name of readdirSync(new URL(dir, PDFJS_ROOT))) {
          if (!keep(dir, name)) continue;
          const out = dir === 'build' ? name : `${dir}/${name}`;
          this.emitFile({ type: 'asset', fileName: `assets/lazy/${PDFJS_DIR}/${out}`, source: readFileSync(new URL(`${dir}/${name}`, PDFJS_ROOT)) });
        }
      }
    },
  };
}

// Read aloud's Phonon engine imports the `phonon-tts` package at run time from its own folder, as
// plain modules, so its worker and WebAssembly file stay out of every chunk and load on first use.
// Only the single-thread build is copied: threads need a cross-origin isolated page (docs/READ_ALOUD.md).
const PHONON_ROOT = new URL('./node_modules/phonon-tts/', import.meta.url);
const PHONON_DIR = `phonon-tts-${JSON.parse(readFileSync(new URL('package.json', PHONON_ROOT), 'utf8')).version}`;
const PHONON_FILES = [
  'index.js', 'hub.js', 'wav.js', 'client.js', 'fetch.js', 'stt.js', 'worker.js', 'device.js', 'threads.js', 'simd.js',
  ...readdirSync(new URL('gpu', PHONON_ROOT)).filter((name) => name.endsWith('.js')).map((name) => `gpu/${name}`),
  'wasm/phonon_tts.js', 'wasm/phonon_tts_bg.wasm',
  'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD_PARTY_LICENSES.md',
];
function phononAssets(shell: boolean): Plugin {
  // Browsers without WebAssembly Relaxed SIMD (Safari) load a second build; Electron's Chromium never does.
  const files = shell ? PHONON_FILES : [...PHONON_FILES, 'wasm/phonon_tts_simd_bg.wasm'];
  return {
    name: 'tessera-phonon-assets',
    apply: 'build',
    generateBundle() {
      for (const name of files) this.emitFile({ type: 'asset', fileName: `assets/lazy/${PHONON_DIR}/${name}`, source: readFileSync(new URL(name, PHONON_ROOT)) });
    },
  };
}

// Optional palettes and heavy libraries are cached on first use to keep offline installation small.
// Core library chunks stay precached because the shell or editor may import them statically.
const CORE_PACKAGES = /node_modules\/(solid-js|@codemirror\/(view|state|language|commands|autocomplete|search|lang-markdown|lang-yaml)|@lezer\/(common|highlight|lr|markdown|yaml)|dompurify|markdown-it|yaml|idb-keyval|lucide|d3-force|d3-quadtree|d3-dispatch|d3-timer|@capacitor)\//;
const isLazyChunk = (ids: string[]) =>
  ids.length > 0 && ids.every((id) => id.startsWith('\0') || (id.includes('/node_modules/') && !CORE_PACKAGES.test(id))
    || /\/src\/features\/pdf\/|\/src\/features\/readAloud\/engines\/phonon\/|\/src\/features\/customize\/themes\/palettes\/|\/docs\/skins\/[^/]+\/(theme\.css|manifest\.json)/.test(id)
    || isEngineOnly(id));
// The diagram editor, its dialogs, embeds and diff canvases do nothing without the engine, which the
// service worker cannot serve (see docs/DIAGRAMS.md), so they are cached on first use. The file
// reader and the command table serve search, links and the shortcut editor offline.
const isEngineOnly = (id: string) => /\/src\/features\/diagrams\/|\/scripts\/drawio_vendor\.json/.test(id)
  && !/\/src\/features\/diagrams\/(model\/(?!openLimits)|commandTable\.ts)/.test(id);

// Lazy modules that load on the same trigger share one chunk, so the service worker precaches
// fewer files (tests/e2e/pwa_service_worker.spec.ts). Only the listed modules move; what they
// import stays where Rollup puts it. A module the entry imports statically never joins a group,
// since the entry would then load the whole group at startup. See docs/STARTUP_BUDGET.md.
const CHUNK_GROUPS: [RegExp, string][] = [
  // main.tsx fetches these right after the first frame.
  [/\/src\/(features\/featureText\.ts|ui\/primitives\/Suggest\.tsx)$/, 'afterFirstFrame'],
  [/\/src\/features\/core\/settings\/(?!index\.tsx)/, 'settings'],
  // The rename handler in lazyFeatures.ts loads defaultRules on its own, so it stays separate.
  [/\/src\/features\/workflow\/templates\/(createNote|applyTemplate|templateVars)\.ts$/, 'templateApply'],
  [/\/src\/features\/customize\/obsidianImport\/(ImportTab|ImportSummary|run)\.tsx$/, 'obsidianImportRun'],
  [/\/src\/features\/sync\/(SettingsTab|SetupDialog|HistoryDialog)\.tsx$/, 'syncDialogs'],
  [/\/src\/features\/workflow\/(random|unique|workspaces|slides|audio)\//, 'workflowTools'],
  [/\/src\/features\/remote\/(missingAtOpen|MissingFolderDialog|OpenRemoteDialog|hostSuggestions|errorText)\.tsx?$|\/src\/features\/remote\/remote\.css$/, 'remoteDialogs'],
  // The PDF reader, its embeds, the demo PDF generator and PDF.js: one lazy chunk, so the entry's
  // preload map names it once.
  [/\/src\/features\/pdf\/|\/node_modules\/pdfjs-dist\//, 'pdf'],
  // The diagram editor fetches its dialogs in idle time after a diagram opens (session.ts).
  [/\/src\/features\/diagrams\/(ui\/(\w+Dialogs?|TablePicker|TemplateChooser|clipboardExport)\.tsx?|templates\/\w+\.ts|exportPrefs\.ts|pdf\.ts)$/, 'diagramDialogs'],
  // Read aloud's startup half and settings tab; the player and engines' audio path stay in runtime.tsx's chunk.
  [/\/src\/features\/readAloud\/(index\.tsx|settings\.ts|engines\/\w+\.ts|text\/(types|chunkModes)\.ts|ui\/(SettingsTab|StatusItem|format|trial)\.tsx?)$/, 'readAloud'],
  // Markdown syntax that both the editor and read aloud's text preparation parse with.
  [/\/src\/editor\/syntax\/(obsidian|taskList)\.ts$|\/node_modules\/@codemirror\/lang-markdown\//, 'markdownSyntax'],
  [/\/src\/features\/panes\/(shared\/|search\/(state|searchLogic)\.ts$|backlinks\/mentions\.ts$|outline\/(section|headingText)\.ts$|bookmarks\/open\.ts$)/, 'panesShared'],
];

type ModuleInfoGetter = (id: string) => { importedIds: readonly string[]; isEntry: boolean } | null;

/** Every module the entries import statically, following re-exports too (an overestimate). */
function staticallyFromEntries(getModuleInfo: ModuleInfoGetter, ids: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const stack = [...ids].filter((id) => getModuleInfo(id)?.isEntry);
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(getModuleInfo(id)?.importedIds ?? []));
  }
  return seen;
}

// Modes: default (web/PWA), "electron" and "capacitor". Shells load the bundle from
// a file-like origin, so their builds use relative asset URLs.
export default defineConfig(({ mode }) => {
  const shell = mode === 'electron' || mode === 'capacitor';
  let eager: Set<string> | null = null;
  return {
    base: shell ? './' : '/',
    plugins: [
      solid(),
      pdfjsAssets(),
      phononAssets(shell),
      // The diagram editor's engine frame, built outside Rollup (see docs/DIAGRAMS.md).
      drawioPlugin(),
      // The service worker belongs to the web shell only. Updates wait until the next launch unless the UI applies them.
      ...(shell
        ? []
        : [
            VitePWA({
              registerType: 'prompt',
              injectRegister: false,
              manifest: false,
              workbox: {
                globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm,webmanifest}'],
                globIgnores: ['drawio/**', 'diagrams/**', 'assets/lazy/**', 'assets/KaTeX_*', 'assets/{inter,fira-code,jetbrains-mono,source-serif-4,newsreader,instrument-sans,figtree,bricolage-grotesque,commit-mono}-*'],
                navigateFallback: '/index.html',
                // The diagram frame must get its own page and policy header, never the app shell.
                navigateFallbackDenylist: [/^\/diagrams\//, /^\/drawio\//],
                cleanupOutdatedCaches: true,
                maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
                runtimeCaching: [
                  {
                    // Files the app page fetches from the engine folder, such as templates. The sandboxed frame's own loads bypass the worker.
                    urlPattern: ({ url }) => url.pathname.startsWith('/drawio/') || url.pathname.startsWith('/diagrams/'),
                    handler: 'StaleWhileRevalidate',
                    options: { cacheName: 'tessera-diagrams', expiration: { maxEntries: 2000 } },
                  },
                  {
                    // Hashed file names never change content, so the first fetched copy is kept.
                    urlPattern: ({ url }) => url.pathname.startsWith('/assets/lazy/') || url.pathname.startsWith('/assets/KaTeX_') || /^\/assets\/(inter|fira-code|jetbrains-mono|source-serif-4|newsreader|instrument-sans|figtree|bricolage-grotesque|commit-mono)-/.test(url.pathname),
                    handler: 'CacheFirst',
                    options: { cacheName: 'tessera-lazy', expiration: { maxEntries: 400 } },
                  },
                ],
              },
            }),
          ]),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        ...(shell ? { 'virtual:pwa-register': fileURLToPath(new URL('./src/platform/pwaRegisterStub.ts', import.meta.url)) } : {}),
      },
      // Mermaid ships its own KaTeX; one copy is enough.
      dedupe: ['katex'],
    },
    css: {
      postcss: {
        plugins: [{
          postcssPlugin: 'tessera-mosaic-scope',
          Rule(rule) {
            if (!rule.source?.input.file?.replaceAll('\\', '/').endsWith('/docs/skins/mosaic/theme.css')) return;
            if (rule.parent?.type === 'atrule' && /(?:^|-)keyframes$/i.test(rule.parent.name)) return;
            // The bundled palette is switchable. The copyable stylesheet keeps its original selectors.
            const mosaic = ':where([data-theme-mosaic], [data-theme-mosaic] > body)';
            if (!rule.selector.startsWith(mosaic)) rule.selectors = rule.selectors.map((selector) => mosaic + selector);
          },
        }],
      },
    },
    define: { __SHELL__: JSON.stringify(shell ? mode : 'web'), __APP_VERSION__: JSON.stringify(APP_VERSION), __PDFJS_DIR__: JSON.stringify(PDFJS_DIR), __PHONON_DIR__: JSON.stringify(PHONON_DIR) },
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      sourcemap: mode !== 'production' ? true : false,
      chunkSizeWarningLimit: 1600,
      // Electron's Chromium supports modulepreload, so its bundle skips the polyfill.
      modulePreload: mode === 'electron' ? { polyfill: false } : undefined,
      rollupOptions: {
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id, { getModuleIds, getModuleInfo }) {
            const group = CHUNK_GROUPS.find(([re]) => re.test(id))?.[1];
            if (!group) return undefined;
            eager ??= staticallyFromEntries(getModuleInfo, getModuleIds());
            return eager.has(id) ? undefined : group;
          },
          chunkFileNames: (chunk) =>
            isLazyChunk(chunk.moduleIds) ? 'assets/lazy/[name]-[hash].js'
              : 'assets/[name]-[hash].js',
          // The PDF reader's stylesheet travels with its lazy chunks, outside the precache.
          assetFileNames: (asset) => (asset.names.includes('pdf.css') ? 'assets/lazy/[name]-[hash][extname]' : 'assets/[name]-[hash][extname]'),
        },
      },
    },
  };
});
