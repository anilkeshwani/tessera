// Black-box launch benchmark, identical for Tessera and Obsidian: launch on a fresh copy of a vault with a fresh
// profile, sample the process tree's CPU until it settles, then record summed physical footprint and idle CPU.
// Uses only ps, footprint and top on processes this script started. Obsidian is never inspected beyond that.
//
// node scripts/perf/blackbox_app_bench.mjs --target tessera|obsidian --master <vault> --work <dir> --runs 5
//   [--footprint-at 60,180,300] [--perf-app <dir>] (Tessera build from build_perf_app.mjs)  [--graph] (Obsidian: pre-written layout with a graph tab)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { footprintMB, sampleTree, settleTime, treeOf, waitForQuietMachine } from './process_tree_sampler.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const target = opt('target');
const master = resolve(opt('master'));
const work = resolve(opt('work'));
const runs = Number(opt('runs', '5'));
const graph = args.includes('--graph');
// Extra footprint readings, in seconds after settle, taken after the idle window (for example 60,180,300).
const laterAt = (opt('footprint-at', '') || '').split(',').filter(Boolean).map(Number);
const OBSIDIAN = '/Applications/Obsidian.app/Contents/MacOS/Obsidian';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(work, { recursive: true });

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopTree(pids) {
  for (const pid of pids) if (alive(pid)) try { process.kill(pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 20 && pids.some(alive); i++) await sleep(250);
  for (const pid of pids) if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {}
  await sleep(500);
  return pids.filter(alive);
}

function topIdle(pids, seconds) {
  const a = ['-l', String(seconds + 1), '-s', '1', '-stats', 'pid,cpu,idlew,power'];
  for (const p of pids) a.push('-pid', String(p));
  const outp = execFileSync('top', a, { encoding: 'utf8', maxBuffer: 16 << 20 });
  let sample = -1;
  const per = {};
  for (const line of outp.split('\n')) {
    if (line.startsWith('Processes:')) sample++;
    const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+([\d.]+)$/);
    if (m && sample >= 1) (per[m[1]] ||= []).push({ cpu: +m[2], idlew: +m[3], power: +m[4] });
  }
  const sum = (k) => Object.values(per).reduce((s, rows) => s + rows.reduce((a, r) => a + r[k], 0) / rows.length, 0);
  return { cpuPct: +sum('cpu').toFixed(2), idleWakeupsPerS: +sum('idlew').toFixed(1), energyImpact: +sum('power').toFixed(2) };
}

async function runOnce(i) {
  const vault = join(work, `${target}-vault-${i}`);
  const profile = join(work, `${target}-profile-${i}`);
  rmSync(vault, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  execFileSync('cp', ['-c', '-R', master, vault]);
  mkdirSync(profile, { recursive: true });
  let cmd;
  let cmdArgs;
  const env = { ...process.env };
  if (target === 'obsidian') {
    // Public format of the vault list; a vault flagged open is opened at launch without the picker.
    writeFileSync(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { [`perf${String(i).padStart(12, '0')}`]: { path: vault, ts: Date.now(), open: true } } }));
    if (graph) {
      mkdirSync(join(vault, '.obsidian'), { recursive: true });
      writeFileSync(join(vault, '.obsidian/workspace.json'), JSON.stringify({ main: { id: 'm', type: 'split', direction: 'vertical', children: [{ id: 't', type: 'tabs', children: [{ id: 'g', type: 'leaf', state: { type: 'graph', state: {} } }] }] }, active: 'g' }));
    }
    cmd = OBSIDIAN;
    cmdArgs = [`--user-data-dir=${profile}`];
  } else {
    cmd = join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
    cmdArgs = [resolve(opt('perf-app')), `--user-data-dir=${profile}`];
    Object.assign(env, { TESSERA_TEST_VAULT: vault, TESSERA_PERF_PASSIVE_MS: '600000', TESSERA_PERF_OUT: join(profile, 'passive.json') });
  }
  const gate = await waitForQuietMachine({ maxLoad: 6, maxWaitMs: 180_000 });
  if (gate.lowMemory) return { i, skipped: 'low memory', gate };
  const t0 = Date.now();
  const child = spawn(cmd, cmdArgs, { env, stdio: 'ignore' });
  const known = new Set([child.pid]);
  const track = () => { try { for (const r of treeOf(child.pid)) known.add(r.pid); } catch {} };
  const sampler = sampleTree(child.pid, { intervalMs: 250, durationMs: 150_000 });
  // Isolation gate: our process must still be running with helpers of its own, and the profile must be in use.
  await sleep(5000);
  track();
  const isolated = alive(child.pid) && known.size > 1 && readdirSync(profile).length > 1;
  if (!isolated) {
    sampler.stop();
    const left = await stopTree([...known]);
    return { i, aborted: true, reason: `isolation check failed: alive=${alive(child.pid)} procs=${known.size} profileEntries=${readdirSync(profile).join(',')}`, left };
  }
  let vaultOpenedAt = null;
  let markerSeen = true;
  // Tessera writes nothing into the vault at launch; its IndexedDB folder in the fresh profile appears once a
  // vault is open (the metadata and search indexes open their databases then).
  const marker = target === 'obsidian' ? join(vault, '.obsidian') : join(profile, 'IndexedDB');
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    track();
    if (vaultOpenedAt === null && existsSync(marker)) vaultOpenedAt = Date.now() - t0;
    // Without the marker after 15 s, settle is measured from launch; the result records markerSeen=false.
    if (vaultOpenedAt === null && Date.now() - t0 > 15000) { vaultOpenedAt = 0; markerSeen = false; }
    const s = sampler.samples;
    if (vaultOpenedAt !== null && s.length > 20 && settleTime(s.filter((x) => x.t > Math.max(1000, vaultOpenedAt)), { pct: 10, holdMs: 3000 }) !== null) break;
    await sleep(500);
  }
  const samples = sampler.samples.slice();
  // Settle: CPU of the whole tree stays under 10% of one core for 3 s, counted from launch (the first second,
  // before the app has started work, is skipped). The marker only checks that the vault was opened at all.
  const settle = settleTime(samples.filter((x) => x.t >= 1000), { pct: 10, holdMs: 3000 });
  const cpuSecondsToSettle = samples.filter((x) => settle !== null && x.t <= settle).reduce((s, x, k, arr) => s + (k ? (x.cpuPct / 100) * ((x.t - arr[k - 1].t) / 1000) : 0), 0);
  await sleep(15000);
  track();
  const pids = treeOf(child.pid).map((r) => r.pid);
  const fp = footprintMB(pids);
  const idle = topIdle(pids, 30);
  const later = [];
  for (const sec of laterAt) {
    const wait = (settle ?? 0) + sec * 1000 - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
    track();
    const f = footprintMB(treeOf(child.pid).map((r) => r.pid));
    later.push({ afterSettleS: sec, totalMB: +Object.values(f).reduce((x, v) => x + (v ?? 0), 0).toFixed(1), byPid: f });
  }
  await sampler.stop();
  const procs = treeOf(child.pid).map((r) => ({ pid: r.pid, comm: r.comm.split('/').pop(), footprintMB: fp[r.pid] == null ? null : +fp[r.pid].toFixed(1) }));
  track();
  const left = await stopTree([...known]);
  let graphKept = null;
  if (target === 'obsidian' && graph) {
    try { graphKept = /"type":\s*"graph"/.test(readFileSync(join(vault, '.obsidian/workspace.json'), 'utf8')); } catch { graphKept = false; }
  }
  rmSync(vault, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
  return {
    i, gate, vaultOpenedMs: vaultOpenedAt, markerSeen, settleMs: settle, cpuSecondsToSettle: +cpuSecondsToSettle.toFixed(2), peakRssMB: Math.max(...samples.map((x) => x.rssMB)),
    footprintTotalMB: +Object.values(fp).reduce((s, v) => s + (v ?? 0), 0).toFixed(1), footprintMissing: Object.values(fp).filter((v) => v == null).length, procs, idle, graphKept, later, left, samples,
  };
}

const results = [];
for (let i = 1; i <= runs; i++) {
  const r = await runOnce(i);
  console.log(JSON.stringify(r).slice(0, 600));
  results.push(r);
  writeFileSync(join(work, `${target}${graph ? '-graph' : ''}-results.json`), JSON.stringify(results, null, 1));
  if (r.aborted) {
    console.log('isolation check failed; stopping without retry');
    break;
  }
}
