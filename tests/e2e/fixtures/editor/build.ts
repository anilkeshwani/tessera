import { build } from 'vite';
import solid from 'vite-plugin-solid';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SRC = fileURLToPath(new URL('../../../../src', import.meta.url));

/** Bundles the standalone editor page (mock App over MemoryFS) into `outDir`. */
export async function buildEditorFixture(outDir: string): Promise<string> {
  if (process.env.TESSERA_EDITOR_DIST) return process.env.TESSERA_EDITOR_DIST;
  await build({
    root: ROOT,
    base: '/',
    logLevel: 'error',
    configFile: false,
    plugins: [solid()],
    resolve: { alias: { '@': SRC } },
    define: { __SHELL__: JSON.stringify('web') },
    build: { outDir, emptyOutDir: true, target: 'es2022', sourcemap: false, minify: false, chunkSizeWarningLimit: 5000 },
  });
  return join(outDir);
}
