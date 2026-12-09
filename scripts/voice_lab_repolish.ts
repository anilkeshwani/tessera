/**
 * Runs raw engine output saved by `voice_lab_samples.ts --raw` through the player's current cleanup
 * and pauses again, without running an engine, so a change to the cleanup can be heard and measured
 * on the very same audio:
 *
 *   npx vite-node scripts/voice_lab_repolish.ts -- --lab <lab folder> --raw <raw folder> --out <folder> \
 *     --engines lab-breeze,lab-qwen3 [--passages 01_news_feature] [--tag after]
 *
 * Reads <raw>/<engine>/<passage>/<chunk>_a<attempt>.wav (the highest attempt of each chunk) and writes
 * <out>/<engine>/<passage>_<tag>.wav with a .chunks.json beside it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { catalogEntry } from '../src/features/readAloud/engines/catalog';
import { applyGain, LoudnessMatcher, polishChunk, skipCue } from '../src/features/readAloud/player/polish';
import { makeChunks } from '../src/features/readAloud/text/chunks';
import { prepareNote } from '../src/features/readAloud/text/prepare';
import { speechText } from '../src/features/readAloud/text/sanitize';
import { assemble, type AssembledChunk } from './voice_lab_assemble';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

export function readWav16(file: string): { samples: Float32Array; sampleRate: number } {
  const b = readFileSync(file);
  const sampleRate = b.readUInt32LE(24);
  let o = 12;
  while (o < b.length && b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4);
  const n = b.readUInt32LE(o + 4) / 2;
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = b.readInt16LE(o + 8 + i * 2) / 32767;
  return { samples, sampleRate };
}

function wav16(samples: Float32Array, sampleRate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return buf;
}

const lab = arg('lab');
const raw = arg('raw');
const out = arg('out');
if (!lab || !raw || !out) throw new Error('--lab, --raw and --out are required');
const tag = `_${arg('tag', 'after')}`;
for (const id of (arg('engines') ?? '').split(',').filter(Boolean)) {
  const info = catalogEntry(id);
  if (!info) throw new Error(`unknown engine ${id}`);
  for (const passage of (arg('passages') ?? '01_news_feature,02_company_briefing').split(',')) {
    const dir = path.join(raw, id.replace(/^lab-/, ''), passage);
    if (!existsSync(dir)) continue;
    const units = prepareNote(readFileSync(path.join(lab, 'texts', `${passage}.txt`), 'utf8'));
    const chunks = makeChunks(units, info.chunking, (u) => speechText(u, info.normalize, info.latinOnly));
    const matcher = new LoudnessMatcher();
    const parts: AssembledChunk[] = [];
    const rows: Record<string, unknown>[] = [];
    let rate = info.sampleRate ?? 24000;
    for (const [i, chunk] of chunks.entries()) {
      const name = (a: number) => path.join(dir, `${String(i).padStart(3, '0')}_a${a}.wav`);
      const attempt = existsSync(name(1)) ? 1 : 0;
      if (!existsSync(name(attempt))) throw new Error(`missing ${name(attempt)}`);
      const { samples, sampleRate } = readWav16(name(attempt));
      rate = sampleRate;
      const p = polishChunk(samples, sampleRate, chunk.text);
      const skipped = p.runaway && attempt === 1;
      const speech = skipped ? skipCue(sampleRate) : applyGain(p.samples, matcher.gainFor(p.samples, sampleRate), sampleRate);
      parts.push({ speech, edges: skipped ? { lead: 0, tail: 0 } : p.edges, pauseAfter: chunk.pauseAfter });
      rows.push({ i, text: chunk.text, units: chunk.units.length, pause_after_ms: chunk.pauseAfter, attempt, lead_s: p.edges.lead, tail_s: p.edges.tail });
    }
    const { audio, spans } = assemble(parts, rate);
    spans.forEach((sp, k) => Object.assign(rows[k], { start: sp.start, end: sp.end, gap_after: sp.gapAfter }));
    const dest = path.join(out, id.replace(/^lab-/, ''));
    mkdirSync(dest, { recursive: true });
    const file = path.join(dest, `${passage}${tag}.wav`);
    writeFileSync(file, wav16(audio, rate));
    writeFileSync(`${file}.chunks.json`, JSON.stringify({ engine: id, voice: info.voices[0].id, sample_rate: rate, variant: 'app-repolish', passage, chunk: JSON.stringify(info.chunking), chunks: rows }, null, 1));
    console.log(`${id} ${passage}: ${(audio.length / rate).toFixed(1)} s -> ${file}`);
  }
}
