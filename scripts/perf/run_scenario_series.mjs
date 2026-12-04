// Runs one scenario N times, each on a fresh APFS clone of the master vault and a fresh profile. Sequential.
// node scripts/perf/run_scenario_series.mjs --app <dir> --master <vault> --work <dir> --scenario <file.cjs> --runs 5 --label name
//   [--foreground] [--timeout 400] [--env K=V]...
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const work = resolve(opt('work'));
const label = opt('label', 'run');
mkdirSync(work, { recursive: true });
const pass = [];
args.forEach((a, i) => { if (a === '--env') pass.push('--env', args[i + 1]); });
if (args.includes('--foreground')) pass.push('--foreground');

for (let i = 1; i <= Number(opt('runs', '5')); i++) {
  const vault = join(work, `${label}-vault-${i}`);
  rmSync(vault, { recursive: true, force: true });
  execFileSync('cp', ['-c', '-R', resolve(opt('master')), vault]);
  const a = [join(root, 'scripts/perf/run_perf_scenario.mjs'), '--app', resolve(opt('app')), '--vault', vault, '--scenario', resolve(opt('scenario')), '--out', join(work, `${label}-${i}.json`), '--timeout', opt('timeout', '400'), ...pass];
  try {
    console.log(execFileSync('node', a, { encoding: 'utf8' }).trim().slice(0, 300));
  } catch (err) {
    console.log(`run ${i} failed: ${String(err.stdout || err).slice(0, 300)}`);
  }
  rmSync(vault, { recursive: true, force: true });
}
