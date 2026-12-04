// Builds a self-contained copy of the Electron app for benchmarking, without touching dist/ or dist-electron/.
// Usage: node scripts/perf/build_perf_app.mjs <outDir>
// Layout: <outDir>/package.json (main: perf_main_shim.cjs), <outDir>/dist (renderer), <outDir>/dist-electron (main, preload).
// electron/main.ts serves the renderer from <app.getAppPath()>/dist and loads preload.cjs from its own directory,
// so pointing Electron at <outDir> makes it use this copy.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = resolve(process.argv[2] ?? '');
if (!process.argv[2] || out === resolve(root) || out.startsWith(join(root, 'dist'))) {
  console.error('Usage: node scripts/perf/build_perf_app.mjs <outDir outside dist/>');
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'dist-electron'), { recursive: true });

const t0 = Date.now();
execFileSync(join(root, 'node_modules/.bin/vite'), ['build', '--mode', 'electron', '--outDir', join(out, 'dist'), '--emptyOutDir'], { cwd: root, stdio: 'inherit' });
const common = { absWorkingDir: root, bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'], sourcemap: true, logLevel: 'warning', alias: { '@': './src' } };
await build({ ...common, entryPoints: ['electron/main.ts'], outfile: join(out, 'dist-electron/main.cjs') });
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: join(out, 'dist-electron/preload.cjs') });
copyFileSync(join(root, 'scripts/perf/perf_main_shim.cjs'), join(out, 'dist-electron/perf_main_shim.cjs'));
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'tessera', productName: 'Tessera', version: '0.0.0-perf', main: 'dist-electron/perf_main_shim.cjs' }, null, 2));
console.log(`perf app built in ${Date.now() - t0} ms at ${out}`);
