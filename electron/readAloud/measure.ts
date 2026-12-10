import { execFile, spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import type { EngineBudget } from '../../src/features/readAloud/engines/types';
import type { ReadAloudHost } from './host';

/**
 * "Read aloud: measure engines on this Mac": each engine reads one fixed passage sentence by
 * sentence, first with the machine idle and then beside a synthetic load that this module starts
 * in child processes of its own and always stops. See docs/READ_ALOUD.md, "Engine budgets".
 */

/** Eight sentences of ordinary prose with a number, a name and a question, about 40 s of speech. */
export const MEASURE_PASSAGE = [
  'The library opened at nine, and by ten the reading room was already full.',
  'Maria found a seat by the window and spread out her notes on coastal erosion.',
  'Her report was due on Friday, and she still had three chapters left to check.',
  'Outside, a delivery van idled while the driver argued with someone on the phone.',
  'She wondered whether the old maps in the archive would show the shoreline in 1850.',
  'The librarian said the archive closed early on Thursdays, which changed her plans.',
  'So she packed her things, bought a coffee, and walked the long way to the harbor.',
  'Would the tide tables from last winter tell her more than the maps ever could?',
];

/** One pass over the passage. */
export interface PassFigures {
  audioSeconds: number;
  wallSeconds: number;
  /** Request to first audio, per sentence, in milliseconds. */
  firstAudioMs: number[];
}

export interface EngineMeasurement {
  engineId: string;
  loadSeconds: number;
  idle: PassFigures;
  loaded: PassFigures;
  /** Peak resident size of the helper process in MB, sampled every 200 ms. */
  rssPeakMb: number;
  /** What MLX reported as allocated after the load, in MB, when the helper says. */
  mlxMb?: number;
  /** `os.loadavg()` over 1 minute at the end of each pass. */
  loadAverage: { idle: number; loaded: number };
  budget: EngineBudget;
}

/** Resident set size of a process this app started, in MB; 0 when it is gone. */
export function rssMb(pid: number): Promise<number> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-o', 'rss=', '-p', String(pid)], (err, out) => resolve(err ? 0 : Number(out.trim()) / 1024 || 0));
  });
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

let seq = 0;

export async function readPassage(host: ReadAloudHost, voice: string, sentences = MEASURE_PASSAGE): Promise<PassFigures> {
  const figures: PassFigures = { audioSeconds: 0, wallSeconds: 0, firstAudioMs: [] };
  for (const text of sentences) {
    const t0 = performance.now();
    let first: number | null = null;
    const handle = host.synthesize(`measure-${++seq}`, text, voice);
    for await (const ev of handle.events) {
      if (ev.type !== 'audio') continue;
      first ??= performance.now() - t0;
      figures.audioSeconds += ev.samples.length / ev.sampleRate;
    }
    figures.wallSeconds += (performance.now() - t0) / 1000;
    if (first !== null) figures.firstAudioMs.push(first);
  }
  return figures;
}

/** Busy work on `threads` cores in one Node child: a steady CPU load the app starts and stops. */
const CPU_LOAD = `
const { Worker } = require('node:worker_threads');
for (let i = 0; i < Number(process.argv[1]); i++) new Worker(process.argv[2], { eval: true });
`;
const CPU_WORKER = 'let x = 0; for (;;) { for (let i = 0; i < 1e6; i++) x = (x * 1103515245 + 12345) % 2147483648; }';

export interface BackgroundLoad {
  /** What the load is, for the record: "4 CPU threads + GPU". */
  label: string;
  stop(): Promise<void>;
  /** Process ids of the load's children, for tests. */
  pids: number[];
}

/** Children alive at any moment, so quitting the app stops them even mid-measurement. */
const live = new Set<ChildProcess>();
let exitHook = false;

function track(child: ChildProcess): void {
  live.add(child);
  child.once('exit', () => live.delete(child));
  if (!exitHook) {
    exitHook = true;
    process.once('exit', () => {
      for (const c of live) c.kill('SIGKILL');
    });
  }
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((r) => child.once('exit', () => r()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
  await gone;
  clearTimeout(timer);
}

export interface LoadOptions {
  /** A Node binary; in Electron `process.execPath` with `ELECTRON_RUN_AS_NODE`. */
  node: string;
  nodeEnv?: NodeJS.ProcessEnv;
  /** Busy CPU threads; half the cores by default. */
  threads?: number;
  /** A GPU load: a command the caller has already wrapped in the voice lab sandbox. */
  gpu?: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };
}

/** Starts the synthetic background load. The caller must `stop` it; quitting the app stops it too. */
export function startBackgroundLoad(opts: LoadOptions): BackgroundLoad {
  const threads = opts.threads ?? Math.max(1, Math.floor(os.cpus().length / 2));
  const children: ChildProcess[] = [];
  const cpu = spawn(opts.node, ['-e', CPU_LOAD, String(threads), CPU_WORKER], { stdio: 'ignore', env: opts.nodeEnv ?? process.env });
  track(cpu);
  children.push(cpu);
  if (opts.gpu) {
    const gpu = spawn(opts.gpu.command, opts.gpu.args, { stdio: 'ignore', cwd: opts.gpu.cwd, env: opts.gpu.env });
    track(gpu);
    children.push(gpu);
  }
  return {
    label: `${threads} CPU threads${opts.gpu ? ' + GPU' : ''}`,
    pids: children.map((c) => c.pid!).filter(Boolean),
    stop: () => Promise.all(children.map(end)).then(() => {}),
  };
}

export interface MeasureDeps {
  /** Starts the engine's helper: built in or from a lab manifest. */
  make(): Promise<{ host: ReadAloudHost & { pid?: number }; modelDir: string; dispose(): void; info: { mlxGb?: number } }>;
  voice: string;
  load(): BackgroundLoad;
  machine: string;
  sentences?: string[];
}

/** Loads one engine, reads the passage idle and under load, and always stops the helper and the load. */
export async function measureEngine(engineId: string, deps: MeasureDeps): Promise<EngineMeasurement> {
  const made = await deps.make();
  let rssPeak = 0;
  const sampler = setInterval(() => {
    if (made.host.pid) void rssMb(made.host.pid).then((m) => (rssPeak = Math.max(rssPeak, m)));
  }, 200);
  let load: BackgroundLoad | null = null;
  try {
    const t0 = performance.now();
    await made.host.start();
    await made.host.load(made.modelDir, deps.voice);
    const loadSeconds = (performance.now() - t0) / 1000;
    const idle = await readPassage(made.host, deps.voice, deps.sentences);
    const idleAvg = os.loadavg()[0];
    load = deps.load();
    // Let the load reach its steady state before timing.
    await new Promise((r) => setTimeout(r, 1500));
    const loaded = await readPassage(made.host, deps.voice, deps.sentences);
    const loadedAvg = os.loadavg()[0];
    if (made.host.pid) rssPeak = Math.max(rssPeak, await rssMb(made.host.pid));
    const mlxMb = made.info.mlxGb === undefined ? undefined : made.info.mlxGb * 1000;
    const rtf = (p: PassFigures) => (p.wallSeconds ? p.audioSeconds / p.wallSeconds : 0);
    const date = new Date().toISOString().slice(0, 10);
    return {
      engineId, loadSeconds, idle, loaded, rssPeakMb: rssPeak, mlxMb,
      loadAverage: { idle: idleAvg, loaded: loadedAvg },
      budget: {
        realTimeFactor: round(rtf(idle)),
        loadedRealTimeFactor: round(rtf(loaded)),
        memoryMb: Math.round(Math.max(rssPeak, mlxMb ?? 0)),
        firstAudioMs: Math.round(median(idle.firstAudioMs)),
        measuredOn: `${deps.machine}, ${date}, load ${load.label}`,
      },
    };
  } finally {
    clearInterval(sampler);
    await load?.stop();
    await made.host.stop().catch(() => {});
    made.dispose();
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

/** "Apple M5" from the CPU model, the name a person would recognize. */
export function machineName(): string {
  return os.cpus()[0]?.model?.trim() || `${os.platform()} ${os.arch()}`;
}
