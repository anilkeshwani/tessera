// Bundles electron/main.ts and electron/preload.ts into dist-electron/ as CommonJS, and the remote
// vault server (server/main.ts) as one ESM file for Node 20 that the app uploads over SSH.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { chmod, cp, readdir, readFile, rm } from 'node:fs/promises';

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

// node-pty loads a native module and runs a helper program from disk, so it ships as plain files too.
// Its prebuilds use Node-API, which needs no rebuild for Electron's ABI.
const pty = `${root}/dist-electron/node-pty`;
for (const part of ['package.json', 'LICENSE', 'lib']) {
  await cp(`${root}/node_modules/node-pty/${part}`, `${pty}/${part}`, { recursive: true, filter: (src) => !/\.(map|test\.js)$/.test(src) });
}
for (const dir of await readdir(`${root}/node_modules/node-pty/prebuilds`)) {
  if (!dir.startsWith('darwin-')) continue;
  await cp(`${root}/node_modules/node-pty/prebuilds/${dir}`, `${pty}/prebuilds/${dir}`, { recursive: true });
  // The npm package ships the helper without its executable bit.
  await chmod(`${pty}/prebuilds/${dir}/spawn-helper`, 0o755);
}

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
