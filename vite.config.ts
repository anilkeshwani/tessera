import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';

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
                navigateFallback: '/index.html',
                cleanupOutdatedCaches: true,
                maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
              },
            }),
          ]),
    ],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    define: { __SHELL__: JSON.stringify(shell ? mode : 'web') },
    worker: { format: 'es' },
    build: { target: 'es2022', sourcemap: mode !== 'production' ? true : false, chunkSizeWarningLimit: 1500 },
  };
});
