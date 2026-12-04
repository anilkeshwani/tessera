// Launches one benchmark build of Tessera (see build_perf_app.mjs) on a vault, runs one scenario module inside
// its main process (see perf_main_shim.cjs) and saves the JSON result. Needs a GUI session, so run it outside
// any command sandbox. Only one instance runs at a time; every process it starts is stopped by PID on exit.
//
// node scripts/perf/run_perf_scenario.mjs --app <perfAppDir> --vault <dir> --scenario <file.cjs> --out <result.json>
//   [--userdata <dir>] (reuse for warm runs; default: fresh temp dir, deleted afterwards)
//   [--timeout 300] seconds  [--trace <file.json>]  [--foreground] (unthrottled rendering for FPS and typing runs)
//   [--sample <file.json>] (black-box CPU and footprint sampling of the process tree, as used for Obsidian)
//   [--env KEY=VALUE]...
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleTree, waitForQuietMachine } from './process_tree_sampler.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
const extraEnv = {};
args.forEach((a, i) => {
  if (a === '--env') {
    const [k, ...v] = args[i + 1].split('=');
    extraEnv[k] = v.join('=');
  }
});

const appDir = resolve(opt('app'));
const vault = resolve(opt('vault'));
const scenario = opt('scenario') ? resolve(opt('scenario')) : '';
const out = resolve(opt('out'));
const timeoutS = Number(opt('timeout', '300'));
const freshUserData = !opt('userdata');
const userData = opt('userdata') ? resolve(opt('userdata')) : mkdtempSync(join(tmpdir(), 'tessera-perf-ud-'));
const electronBin = join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');

const gate = await waitForQuietMachine({ maxLoad: Number(opt('max-load', '6')), maxWaitMs: 180_000 });
if (gate.lowMemory) {
  console.error(`free memory too low (${gate.freePct}%), not launching`);
  process.exit(3);
}

rmSync(out, { force: true });
const t0 = Date.now();
const child = spawn(electronBin, [appDir, `--user-data-dir=${userData}`], {
  env: {
    ...process.env,
    ...extraEnv,
    TESSERA_TEST_VAULT: vault,
    TESSERA_PERF_T0: String(t0),
    ...(scenario ? { TESSERA_PERF_SCENARIO: scenario } : { TESSERA_PERF_PASSIVE_MS: opt('passive-ms', '8000') }),
    TESSERA_PERF_OUT: out,
    TESSERA_PERF_TIMEOUT_MS: String(timeoutS * 1000 - 5000),
    ...(opt('trace') ? { TESSERA_PERF_TRACE: resolve(opt('trace')) } : {}),
    ...(flag('foreground') ? { TESSERA_PERF_FOREGROUND: '1' } : {}),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const pidFile = join(tmpdir(), `tessera-perf-${child.pid}.pid`);
writeFileSync(pidFile, String(child.pid));
let stderr = '';
child.stdout.on('data', (d) => (stderr += d));
child.stderr.on('data', (d) => (stderr += d));

/** Descendants of our own Electron process, recorded while it lives so cleanup never needs a name match. */
const known = new Set([child.pid]);
const scanTree = () => {
  try {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    let grew = true;
    while (grew) {
      grew = false;
      for (const [pid, ppid] of rows) if (!known.has(pid) && known.has(ppid)) { known.add(pid); grew = true; }
    }
  } catch {
    // ps failed; keep what we have.
  }
};
const scanner = setInterval(scanTree, 500);

let sampler = null;
if (opt('sample')) sampler = sampleTree(child.pid, { intervalMs: 500, durationMs: Number(opt('sample-ms', '60000')) });

const exited = new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
const timer = setTimeout(() => {
  console.error(`hard timeout after ${timeoutS} s`);
  stop();
}, timeoutS * 1000);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stop() {
  scanTree();
  for (const pid of known) if (alive(pid)) try { process.kill(pid, 'SIGTERM'); } catch {}
  await new Promise((r) => setTimeout(r, 3000));
  for (const pid of known) if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
}

const res = await exited;
clearTimeout(timer);
clearInterval(scanner);
const samples = sampler ? await sampler.stop() : null;
await new Promise((r) => setTimeout(r, 1500));
const leftovers = [...known].filter(alive);
if (leftovers.length) await stop();
const stillAlive = [...known].filter(alive);
if (freshUserData && flag('keep-userdata') === false) rmSync(userData, { recursive: true, force: true });
rmSync(pidFile, { force: true });

let result = null;
if (existsSync(out)) {
  result = JSON.parse(readFileSync(out, 'utf8'));
  result.runner = { t0, wallMs: Date.now() - t0, exit: res, gate, loadAtEnd: loadavg(), pids: [...known], leftoversKilled: leftovers, stillAlive, samples };
  writeFileSync(out, JSON.stringify(result, null, 1));
}
console.log(JSON.stringify({ out, ok: !!result?.ok, error: result?.error ?? (result ? undefined : `no result; exit ${JSON.stringify(res)}; ${stderr.slice(-2000)}`), gate, stillAlive }));
process.exit(result?.ok ? 0 : 1);
