// Cold and warm startup series: for each run, a fresh APFS clone of the master vault and a fresh profile (cold),
// then a second launch on the same vault and profile (warm). Runs sequentially, never two apps at once.
// node scripts/perf/run_startup_series.mjs --app <perfAppDir> --master <vaultDir> --work <dir> --runs 5 [--idle-ms 15000] [--passive]
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const app = resolve(opt('app'));
const master = resolve(opt('master'));
const work = resolve(opt('work'));
const runs = Number(opt('runs', '5'));
const idle = opt('idle-ms', '15000');
const label = opt('label', 'startup');
const passive = args.includes('--passive');
mkdirSync(work, { recursive: true });

const runOne = (vault, userdata, out) => {
  const a = [join(root, 'scripts/perf/run_perf_scenario.mjs'), '--app', app, '--vault', vault, '--userdata', userdata, '--out', out, '--timeout', '300'];
  if (passive) a.push('--passive-ms', '6000');
  else a.push('--scenario', join(root, 'scripts/perf/scenarios/startup_memory.cjs'), '--env', `PERF_IDLE_MS=${idle}`);
  try {
    console.log(execFileSync('node', a, { encoding: 'utf8' }).trim().slice(0, 400));
  } catch (err) {
    console.log(`run failed: ${String(err.stdout || err).slice(0, 400)}`);
  }
};

for (let i = 1; i <= runs; i++) {
  const vault = join(work, `vault-${i}`);
  const ud = join(work, `ud-${i}`);
  rmSync(vault, { recursive: true, force: true });
  rmSync(ud, { recursive: true, force: true });
  execFileSync('cp', ['-c', '-R', master, vault]);
  mkdirSync(ud, { recursive: true });
  runOne(vault, ud, join(work, `${label}-cold-${i}.json`));
  runOne(vault, ud, join(work, `${label}-warm-${i}.json`));
  rmSync(vault, { recursive: true, force: true });
  rmSync(ud, { recursive: true, force: true });
}
