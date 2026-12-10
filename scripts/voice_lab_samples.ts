/**
 * Renders passages through the voice lab engines exactly as the player would (text preparation,
 * normalization, sanitizing, chunking, guards, trimming, loudness and pauses) and writes WAV files the
 * owner can listen to before the trial. It drives the same HelperHost and sandbox profile as the app,
 * without Electron. Run on a Mac with one or more lab folders (comma separated; a folder with
 * engines.json offers its manifest engines):
 *
 *   npx vite-node scripts/voice_lab_samples.ts -- --lab <lab folder>[,<lab folder>] --out <folder> \
 *     [--engines lab-ming,lab-phonon] [--passages 01_news_feature,02_company_briefing or /path/to/text.txt] \
 *     [--chunking default|sentence|pair|paragraph] [--words N] [--tag name] [--raw <folder>]
 *
 * Writes <out>/<engine>/<passage>[_<tag>].wav, a .chunks.json beside it in the lab's analysis format
 * and <out>/summary[_<tag>].json. Passages come from texts/<name>.txt in the engine's lab. With --raw, every attempt's
 * untrimmed audio goes to <raw>/<engine>/<passage>/<chunk>_a<attempt>.wav, for offline analysis.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLabHost, inspectVoiceLabs, VOICE_LAB_CHECKER_ID } from '../electron/readAloud/voiceLab';
import { catalogEntry, ENGINE_CATALOG } from '../src/features/readAloud/engines/catalog';
import type { ChunkPolicy, SynthEvent } from '../src/features/readAloud/engines/types';
import { applyGain, LoudnessMatcher } from '../src/features/readAloud/player/polish';
import { renderChunk } from '../src/features/readAloud/player/renderChunk';
import { assemble, type AssembledChunk } from './voice_lab_assemble';
import { chunkPolicyFor, type ChunkMode } from '../src/features/readAloud/text/chunkModes';
import { makeChunks } from '../src/features/readAloud/text/chunks';
import { prepareNote } from '../src/features/readAloud/text/prepare';
import { speechText } from '../src/features/readAloud/text/sanitize';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const lab = arg('lab');
const out = arg('out');
if (!lab || !out) throw new Error('--lab and --out are required');
const passages = (arg('passages') ?? '01_news_feature,02_company_briefing').split(',');
const chunking = (arg('chunking') ?? 'default') as ChunkMode | 'default';
const maxWords = Number(arg('words') ?? 0);
const tag = arg('tag') ? `_${arg('tag')}` : '';
const rawDir = arg('raw');
const helperDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'electron', 'readAloud', 'voiceLab');

function wav16(samples: Float32Array, sampleRate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return buf;
}

function rssGb(pid: number): number {
  try {
    return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) / 1e6;
  } catch {
    return 0;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const passageText = (name: string, folder: string) => {
  // A name with a slash is a text file of its own; others are the passages of the engine's lab.
  let t = readFileSync(name.includes('/') ? name : path.join(folder, 'texts', `${name}.txt`), 'utf8');
  if (maxWords) {
    // Cut at the paragraph that reaches the word budget.
    const paras = t.split('\n');
    let n = 0;
    const kept: string[] = [];
    for (const p of paras) {
      if (n >= maxWords) break;
      kept.push(p);
      n += p.split(/\s+/).filter(Boolean).length;
    }
    t = kept.join('\n');
  }
  return t;
};

const { status, specs } = await inspectVoiceLabs(lab.split(','), new Set([...ENGINE_CATALOG.map((e) => e.id), VOICE_LAB_CHECKER_ID]));
for (const l of status.labs) {
  if (!l.valid) throw new Error(`Not a usable lab folder: ${l.folder}: ${l.problems.join(' ')}`);
  for (const problem of l.problems) console.log(`${l.folder}: ${problem}`);
}
const engines = (arg('engines') ?? [...specs.keys()].join(',')).split(',');
const summary: Record<string, unknown>[] = [];
const pids: number[] = [];

for (const id of engines) {
  const info = catalogEntry(id) ?? status.infos.find((e) => e.id === id);
  const spec = specs.get(id);
  if (!info || !spec || !status.engines[id]?.available) {
    summary.push({ engine: id, error: status.engines[id]?.problem ?? 'unknown engine' });
    continue;
  }
  const voice = arg('voice') ?? info.voices[0].id;
  const policy: ChunkPolicy = chunking === 'default' ? info.chunking : chunkPolicyFor(chunking, id);
  const infos: Record<string, unknown>[] = [];
  const t0 = Date.now();
  const loadBefore = os.loadavg()[0];
  const realTimeFactor = info.realTimeFactor ?? info.budget?.loadedRealTimeFactor;
  const { host, modelDir, dispose } = await createLabHost(spec, { helperDir, info: (h) => infos.push(h), log: (l) => process.stderr.write(`[${id}] ${l}\n`) });
  let peakRss = 0;
  try {
    await host.start();
    const pid = host.pid!;
    pids.push(pid);
    const poll = setInterval(() => { peakRss = Math.max(peakRss, rssGb(pid)); }, 500);
    await host.load(modelDir, voice);
    const loadMs = Date.now() - t0;
    let seq = 0;
    for (const passage of passages) {
      const units = prepareNote(passageText(passage, spec.folder));
      const chunks = makeChunks(units, policy, (u) => speechText(u, info.normalize, info.latinOnly));
      const matcher = new LoudnessMatcher();
      const parts: AssembledChunk[] = [];
      const rows: Record<string, unknown>[] = [];
      let rate = info.sampleRate ?? 24000;
      let synthMs = 0;
      let rawSeconds = 0;
      const guards = { retried: 0, skipped: 0, timedOut: 0, suspect: 0, tailCuts: 0 };
      let firstBlockMs: number | null = null;
      let firstChunkMs: number | null = null;
      const readingStart = Date.now();
      for (const [i, chunk] of chunks.entries()) {
        const started = Date.now();
        const load1 = os.loadavg()[0];
        const doneBefore = infos.length;
        const attempts: { attempt: number; parts: Float32Array[]; rate: number }[] = [];
        const synth = (text: string, attempt: number, signal: AbortSignal): AsyncIterable<SynthEvent> => {
          const h = host.synthesize(`s${++seq}`, text, voice, undefined, attempt);
          signal.addEventListener('abort', () => h.cancel());
          if (!rawDir) return h.events;
          const rec = { attempt, parts: [] as Float32Array[], rate };
          attempts.push(rec);
          return (async function* () {
            for await (const ev of h.events) {
              if (ev.type === 'audio') {
                rec.parts.push(ev.samples);
                rec.rate = ev.sampleRate;
              }
              yield ev;
            }
          })();
        };
        const r = await renderChunk(synth, chunk.text, new AbortController().signal, rate, undefined, realTimeFactor);
        const wall = Date.now() - started;
        const helperWall = infos.slice(doneBefore).filter((h) => typeof h.wallSeconds === 'number').map((h) => h.wallSeconds as number);
        if (rawDir) {
          const dirRaw = path.join(rawDir, id.replace(/^lab-/, ''), path.basename(passage, '.txt'));
          mkdirSync(dirRaw, { recursive: true });
          for (const a of attempts) {
            const n = a.parts.reduce((k, p) => k + p.length, 0);
            const buf = new Float32Array(n);
            let k = 0;
            for (const p of a.parts) { buf.set(p, k); k += p.length; }
            writeFileSync(path.join(dirRaw, `${String(i).padStart(3, '0')}_a${a.attempt}.wav`), wav16(buf, a.rate));
          }
        }
        if (i === 0) {
          firstBlockMs = r.firstAudioMs;
          firstChunkMs = Date.now() - readingStart;
        }
        synthMs += wall;
        rawSeconds += r.rawSeconds;
        rate = r.sampleRate;
        if (r.guard !== 'ok') guards[r.guard]++;
        if (r.tailCutSeconds > 0) guards.tailCuts++;
        const gain = r.guard === 'skipped' ? 1 : matcher.gainFor(r.samples, r.sampleRate);
        const speech = applyGain(r.samples, gain, r.sampleRate);
        rows.push({
          i, text: chunk.text, units: chunk.units.length, pause_after_ms: chunk.pauseAfter,
          sentences: chunk.units.map((u) => speechText(units[u], info.normalize, info.latinOnly)), guard: r.guard,
          tail_cut_s: r.tailCutSeconds, first_ms: r.firstAudioMs, wall_ms: wall, helper_wall_s: helperWall, load1: Number(load1.toFixed(2)), raw_s: r.rawSeconds, gain: Number(gain.toFixed(3)), helper_rss_gb: Number(rssGb(pid).toFixed(3)),
        });
        parts.push({ speech, edges: r.edges, pauseAfter: chunk.pauseAfter });
      }
      const { audio: all, spans } = assemble(parts, rate);
      spans.forEach((sp, k) => Object.assign(rows[k], { start: sp.start, end: sp.end, gap_after: sp.gapAfter }));
      const pos = all.length;
      const dir = path.join(out, id.replace(/^lab-/, ''));
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${path.basename(passage, '.txt')}${tag}.wav`);
      writeFileSync(file, wav16(all, rate));
      writeFileSync(`${file}.chunks.json`, JSON.stringify({ engine: id, voice, sample_rate: rate, variant: 'app', passage, chunk: chunking === 'default' ? JSON.stringify(policy) : chunking, chunks: rows }, null, 1));
      const row = {
        engine: id, voice, passage, chunking: chunking === 'default' ? policy : chunking, chunks: chunks.length,
        load_ms: loadMs, first_block_ms: firstBlockMs, first_chunk_ready_ms: firstChunkMs,
        audio_s: Number((pos / rate).toFixed(1)), raw_s: Number(rawSeconds.toFixed(1)), x_real_time: Number((rawSeconds / (synthMs / 1000)).toFixed(2)),
        ...guards, wav: file,
      };
      summary.push(row);
      console.log(JSON.stringify(row));
    }
    clearInterval(poll);
  } catch (err) {
    summary.push({ engine: id, error: (err as Error).message, load1: Number(loadBefore.toFixed(1)) });
    console.log(`${id} failed: ${(err as Error).message}`);
  } finally {
    await host.stop();
    dispose();
  }
  const loaded = infos.find((h) => h.t === 'loaded');
  const netAttempts = Math.max(0, ...infos.map((h) => (typeof h.netAttempts === 'number' ? h.netAttempts : 0)));
  summary.push({ engine: id, loaded, mlx_active_gb: loaded?.mlxActiveGb, peak_rss_gb: Number(peakRss.toFixed(2)), net_attempts: netAttempts, load1_before: Number(loadBefore.toFixed(1)), load1_after: Number(os.loadavg()[0].toFixed(1)), helper_alive_after_stop: alive(pids.at(-1) ?? 0) });
  console.log(JSON.stringify(summary.at(-1)));
}

await new Promise((r) => setTimeout(r, 500));
const orphans = pids.filter(alive);
summary.push({ orphans });
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `summary${tag}.json`), JSON.stringify(summary, null, 1));
console.log(`orphans after run: ${orphans.length ? orphans.join(', ') : 'none'}`);
