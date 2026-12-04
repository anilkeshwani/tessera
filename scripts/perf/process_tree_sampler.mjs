// Black-box process observation shared by the Tessera and Obsidian benchmarks: CPU time and memory of a process
// tree rooted at a PID this script's caller launched. Uses only `ps`, `footprint` and `memory_pressure`.
import { execFileSync } from 'node:child_process';
import { loadavg } from 'node:os';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "1:02.50" or "01:02:03" (ps TIME) to seconds. */
function cpuSeconds(s) {
  const parts = s.split(':').map(Number);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

export function treeOf(rootPid) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time=,rss=,comm=']).toString().trim().split('\n').map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+([\d:.]+)\s+(\d+)\s+(.*)$/);
    return m && { pid: +m[1], ppid: +m[2], cpuS: cpuSeconds(m[3]), rssKb: +m[4], comm: m[5] };
  }).filter(Boolean);
  const tree = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (!tree.has(r.pid) && tree.has(r.ppid)) { tree.add(r.pid); grew = true; }
  }
  return rows.filter((r) => tree.has(r.pid));
}

/** macOS physical footprint per PID in MB (the "Memory" column of Activity Monitor). */
export function footprintMB(pids) {
  const out = {};
  for (const pid of pids) {
    try {
      const txt = execFileSync('footprint', ['-p', String(pid)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      const m = txt.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
      out[pid] = m ? +m[1] * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1) : null;
    } catch {
      out[pid] = null;
    }
  }
  return out;
}

export function freeMemoryPct() {
  try {
    const m = execFileSync('memory_pressure', ['-Q']).toString().match(/free percentage:\s*(\d+)%/);
    return m ? +m[1] : null;
  } catch {
    return null;
  }
}

/** Waits until the 1-minute load average drops to `maxLoad` (at most `maxWaitMs`), and reports memory. */
export async function waitForQuietMachine({ maxLoad = 6, maxWaitMs = 180_000, minFreePct = 20 } = {}) {
  const start = Date.now();
  while (loadavg()[0] > maxLoad && Date.now() - start < maxWaitMs) await sleep(5000);
  const freePct = freeMemoryPct();
  return { load1: +loadavg()[0].toFixed(2), waitedMs: Date.now() - start, disturbed: loadavg()[0] > maxLoad, freePct, lowMemory: freePct !== null && freePct < minFreePct };
}

/**
 * Samples total CPU (percent of one core, summed over the tree) and RSS of the tree every `intervalMs`.
 * Returns a handle whose stop() resolves to the samples.
 */
export function sampleTree(rootPid, { intervalMs = 500, durationMs = 60_000 } = {}) {
  const samples = [];
  let prev = null;
  let stopped = false;
  const t0 = Date.now();
  const loop = (async () => {
    while (!stopped && Date.now() - t0 < durationMs) {
      let rows;
      try {
        rows = treeOf(rootPid);
      } catch {
        break;
      }
      if (!rows.length) break;
      const t = Date.now();
      const cpu = rows.reduce((s, r) => s + r.cpuS, 0);
      if (prev) samples.push({ t: t - t0, cpuPct: +(((cpu - prev.cpu) / ((t - prev.t) / 1000)) * 100).toFixed(1), rssMB: +(rows.reduce((s, r) => s + r.rssKb, 0) / 1024).toFixed(1), procs: rows.length });
      prev = { t, cpu };
      await sleep(intervalMs);
    }
  })();
  return {
    stop: async () => {
      stopped = true;
      await loop;
      return samples;
    },
    samples,
  };
}

/** First time after which tree CPU stays below `pct` for `holdMs`. */
export function settleTime(samples, { pct = 10, holdMs = 3000 } = {}) {
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].cpuPct >= pct) continue;
    let j = i;
    while (j < samples.length && samples[j].cpuPct < pct) j++;
    if (j < samples.length || samples[samples.length - 1].t - samples[i].t >= holdMs) {
      if (samples[Math.min(j, samples.length - 1)].t - samples[i].t >= holdMs) return samples[i].t;
    }
    i = j;
  }
  return null;
}
