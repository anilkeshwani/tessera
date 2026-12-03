import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { fileURLToPath } from 'node:url';

// Modes: default (web/PWA), "electron" and "capacitor". Shells load the bundle from
// a file-like origin, so their builds use relative asset URLs.
export default defineConfig(({ mode }) => ({
  base: mode === 'electron' || mode === 'capacitor' ? './' : '/',
  plugins: [solid()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { __SHELL__: JSON.stringify(mode === 'electron' || mode === 'capacitor' ? mode : 'web') },
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: mode !== 'production' ? true : false, chunkSizeWarningLimit: 1500 },
}));
