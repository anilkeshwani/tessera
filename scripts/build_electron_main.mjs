// Bundles electron/main.ts and electron/preload.ts into dist-electron/ as CommonJS, and the remote
// vault server (server/main.ts) as one ESM file for Node 20 that the app uploads over SSH.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { cp, readFile, rm } from 'node:fs/promises';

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

// The voice lab helper is Python; it ships as plain files next to the bundle (unpacked from the asar).
await cp(`${root}/electron/readAloud/voiceLab`, `${root}/dist-electron/voice-lab`, {
  recursive: true,
  filter: (src) => !src.includes('__pycache__'),
});

const pkg = JSON.parse(await readFile(`${root}/package.json`, 'utf8'));
await build({
  ...common,
  entryPoints: ['server/main.ts'],
  outfile: 'dist-electron/tessera-server.mjs',
  format: 'esm',
  target: 'node20',
  external: [],
  // No source map: the bundle is hashed and uploaded as one plain file.
  sourcemap: false,
  define: { __TESSERA_APP_VERSION__: JSON.stringify(pkg.version) },
});
