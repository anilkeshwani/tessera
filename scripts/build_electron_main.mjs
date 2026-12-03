// Bundles electron/main.ts and electron/preload.ts into dist-electron/ as CommonJS.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';

const root = fileURLToPath(new URL('..', import.meta.url));
const common = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  alias: { '@': './src' },
};

await rm(`${root}/dist-electron`, { recursive: true, force: true });
await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.cjs' });
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs' });
