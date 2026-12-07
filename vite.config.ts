import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// TESSERA_VERSION labels a build that package.json does not describe, such as a release candidate.
const APP_VERSION: string = process.env.TESSERA_VERSION || JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

// Optional palettes and heavy libraries are cached on first use to keep offline installation small.
// Core library chunks stay precached because the shell or editor may import them statically.
const CORE_PACKAGES = /node_modules\/(solid-js|@codemirror\/(view|state|language|commands|autocomplete|search|lang-markdown|lang-yaml)|@lezer\/(common|highlight|lr|markdown|yaml)|dompurify|markdown-it|yaml|idb-keyval|lucide|d3-force|d3-quadtree|d3-dispatch|d3-timer|@capacitor)\//;
const isLazyChunk = (ids: string[]) =>
  ids.length > 0 && ids.every((id) => id.startsWith('\0') || (id.includes('/node_modules/') && !CORE_PACKAGES.test(id))
    || /\/src\/features\/customize\/themes\/palettes\/|\/docs\/skins\/[^/]+\/(theme\.css|manifest\.json)/.test(id));

// Modes: default (web/PWA), "electron" and "capacitor". Shells load the bundle from
// a file-like origin, so their builds use relative asset URLs.
export default defineConfig(({ mode }) => {
  const shell = mode === 'electron' || mode === 'capacitor';
  return {
    base: shell ? './' : '/',
    plugins: [
      solid(),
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
                globIgnores: ['assets/lazy/**', 'assets/KaTeX_*', 'assets/{inter,fira-code,jetbrains-mono,source-serif-4,newsreader,instrument-sans,figtree,bricolage-grotesque,commit-mono}-*'],
                navigateFallback: '/index.html',
                cleanupOutdatedCaches: true,
                maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
                runtimeCaching: [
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
    define: { __SHELL__: JSON.stringify(shell ? mode : 'web'), __APP_VERSION__: JSON.stringify(APP_VERSION) },
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      sourcemap: mode !== 'production' ? true : false,
      chunkSizeWarningLimit: 1600,
      rollupOptions: {
        output: {
          chunkFileNames: (chunk) =>
            isLazyChunk(chunk.moduleIds) ? 'assets/lazy/[name]-[hash].js'
              : 'assets/[name]-[hash].js',
        },
      },
    },
  };
});
