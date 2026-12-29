/**
 * Clean-up applied to every chunk of every PCM engine, so an engine trial compares voices and not
 * levels or pauses: edges trimmed to the speech, a conservative cut of a quiet trailing fragment,
 * loudness matched to one target and a guard against runaway chunks. Pure functions, no DOM, so the
 * voice lab script (scripts/voice_lab_samples.ts) produces exactly what the player plays.
 */

const FRAME_SECONDS = 0.01;
/** A frame counts as speech when it is within this many dB of the chunk's loudest frame. */
const SPEECH_RANGE_DB = 40;
/** And above this absolute level, so a silent chunk stays silent. */
const FLOOR_DB = -60;
const LEAD_PAD_SECONDS = 0.02;
const TRAIL_PAD_SECONDS = 0.05;
const FADE_SECONDS = 0.005;

/**
 * The pause a listener hears between two sentences, the same for every engine; a unit's own pause
 * (paragraph, list item, heading) adds to it. Inside multi-sentence chunks the engines paused 0.35 to
 * 0.98 s on their own (Qwen3 0.41 to 0.66, Kokoro 0.58 to 0.72), so 0.5 s sits in their range.
 */
export const SENTENCE_GAP_MS = 500;
/** Frames this far below a chunk's speech level (its 90th percentile frame) are heard as silence. */
const HEARD_RANGE_DB = 30;

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** RMS level in dBFS of consecutive 10 ms frames. */
export function frameLevels(samples: Float32Array, sampleRate: number): Float64Array {
  const n = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  const frames = Math.ceil(samples.length / n);
  const out = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const end = Math.min(samples.length, (f + 1) * n);
    for (let i = f * n; i < end; i++) sum += samples[i] * samples[i];
    out[f] = db(Math.sqrt(sum / Math.max(1, end - f * n)));
  }
  return out;
}

function speechThreshold(levels: Float64Array): number {
  let max = -Infinity;
  for (const l of levels) if (l > max) max = l;
  return Math.max(FLOOR_DB, max - SPEECH_RANGE_DB);
}

/** Sample range that holds speech, or null when the chunk is silent. */
export function speechBounds(samples: Float32Array, sampleRate: number): { start: number; end: number } | null {
  const levels = frameLevels(samples, sampleRate);
  const th = speechThreshold(levels);
  let first = -1;
  let last = -1;
  for (let f = 0; f < levels.length; f++) {
    if (levels[f] >= th) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) return null;
  const n = Math.round(sampleRate * FRAME_SECONDS);
  return { start: first * n, end: Math.min(samples.length, (last + 1) * n) };
}

function fade(buf: Float32Array, sampleRate: number): Float32Array {
  const n = Math.min(Math.floor(buf.length / 2), Math.round(sampleRate * FADE_SECONDS));
  for (let i = 0; i < n; i++) {
    const g = i / n;
    buf[i] *= g;
    buf[buf.length - 1 - i] *= g;
  }
  return buf;
}

/** Cuts leading and trailing silence down to short pads, with 5 ms fades so the cut never clicks. */
export function trimEdges(samples: Float32Array, sampleRate: number): Float32Array {
  const b = speechBounds(samples, sampleRate);
  if (!b) return new Float32Array(0);
  const start = Math.max(0, b.start - Math.round(LEAD_PAD_SECONDS * sampleRate));
  const end = Math.min(samples.length, b.end + Math.round(TRAIL_PAD_SECONDS * sampleRate));
  return fade(samples.slice(start, end), sampleRate);
}

interface Segment { from: number; to: number; level: number }

/** Runs of speech frames separated by at least `gapFrames` of non-speech. Level is the mean frame dB. */
function segments(levels: Float64Array, th: number, gapFrames: number): Segment[] {
  const out: Segment[] = [];
  let cur: Segment | null = null;
  let quiet = 0;
  let sum = 0;
  let count = 0;
  for (let f = 0; f < levels.length; f++) {
    if (levels[f] >= th) {
      if (!cur) {
        cur = { from: f, to: f + 1, level: 0 };
        sum = 0;
        count = 0;
      }
      cur.to = f + 1;
      sum += levels[f];
      count++;
      quiet = 0;
    } else if (cur && ++quiet >= gapFrames) {
      cur.level = sum / count;
      out.push(cur);
      cur = null;
    }
  }
  if (cur) {
    cur.level = sum / count;
    out.push(cur);
  }
  return out;
}

/**
 * Removes a quiet fragment after the last word: a short burst (at most 0.45 s) that follows a pause
 * of at least 0.3 s and is 10 dB or more below the speech before it. Some models add a stray syllable
 * after a sentence end. Real final words are louder and closer, so they are kept. Returns the input
 * when nothing qualifies.
 */
export function trimTrailingFragment(samples: Float32Array, sampleRate: number): { samples: Float32Array; cutSeconds: number } {
  const levels = frameLevels(samples, sampleRate);
  const th = speechThreshold(levels);
  const segs = segments(levels, th, Math.round(0.3 / FRAME_SECONDS));
  if (segs.length < 2) return { samples, cutSeconds: 0 };
  const last = segs[segs.length - 1];
  const body = segs.slice(0, -1);
  const bodyFrames = body.reduce((n, s) => n + (s.to - s.from), 0);
  const bodyLevel = body.reduce((n, s) => n + s.level * (s.to - s.from), 0) / bodyFrames;
  const short = (last.to - last.from) * FRAME_SECONDS <= 0.45;
  if (!short || bodyFrames * FRAME_SECONDS < 0.6 || last.level > bodyLevel - 10) return { samples, cutSeconds: 0 };
  const n = Math.round(sampleRate * FRAME_SECONDS);
  const end = Math.min(samples.length, body[body.length - 1].to * n + Math.round(TRAIL_PAD_SECONDS * sampleRate));
  return { samples: fade(samples.slice(0, end), sampleRate), cutSeconds: (samples.length - end) / sampleRate };
}

// K-weighting (ITU-R BS.1770): a high shelf and a high pass, designed for any sample rate the way pyloudnorm does.
function biquad(b: number[], a: number[], x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

function shelf(fs: number): [number[], number[]] {
  const G = 4, Q = Math.SQRT1_2, fc = 1500;
  const A = 10 ** (G / 40), w0 = (2 * Math.PI * fc) / fs, alpha = Math.sin(w0) / (2 * Q), c = Math.cos(w0);
  const b = [A * (A + 1 + (A - 1) * c + 2 * Math.sqrt(A) * alpha), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - 2 * Math.sqrt(A) * alpha)];
  const a = [A + 1 - (A - 1) * c + 2 * Math.sqrt(A) * alpha, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - 2 * Math.sqrt(A) * alpha];
  return [b.map((v) => v / a[0]), a.map((v) => v / a[0])];
}

function highPass(fs: number): [number[], number[]] {
  const Q = 0.5, fc = 38;
  const w0 = (2 * Math.PI * fc) / fs, alpha = Math.sin(w0) / (2 * Q), c = Math.cos(w0);
  const b = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a = [1 + alpha, -2 * c, 1 - alpha];
  return [b.map((v) => v / a[0]), a.map((v) => v / a[0])];
}

/** Mean square of K-weighted 400 ms blocks (75% overlap), for gating. */
function blockPowers(samples: Float32Array, sampleRate: number): number[] {
  const [sb, sa] = shelf(sampleRate);
  const [hb, ha] = highPass(sampleRate);
  const k = biquad(hb, ha, biquad(sb, sa, samples));
  const size = Math.round(0.4 * sampleRate);
  const step = Math.round(0.1 * sampleRate);
  const powers: number[] = [];
  if (k.length < size) {
    let s = 0;
    for (const v of k) s += v * v;
    return k.length ? [s / k.length] : [];
  }
  for (let start = 0; start + size <= k.length; start += step) {
    let s = 0;
    for (let i = start; i < start + size; i++) s += k[i] * k[i];
    powers.push(s / size);
  }
  return powers;
}

const lufs = (power: number) => -0.691 + 10 * Math.log10(power);

/** Gated integrated loudness in LUFS (absolute gate -70, relative gate -10 LU), or null for silence. */
export function integratedLoudness(samples: Float32Array, sampleRate: number): number | null {
  const powers = blockPowers(samples, sampleRate).filter((p) => p > 0 && lufs(p) > -70);
  if (!powers.length) return null;
  const rel = lufs(powers.reduce((n, p) => n + p, 0) / powers.length) - 10;
  const gated = powers.filter((p) => lufs(p) > rel);
  return lufs(gated.reduce((n, p) => n + p, 0) / gated.length);
}

/** Speech level every engine is brought to. */
export const TARGET_LUFS = -18;
const MAX_GAIN_DB = 18;
const PEAK_LIMIT = 0.95;

/**
 * Matches an engine's level to `TARGET_LUFS` with one gain for the whole reading, from the running
 * loudness of the chunks so far. A per-chunk gain would flatten the natural level differences between
 * sentences. Before the first chunk is measured it uses the engine's loudness from an earlier reading,
 * if any. Peaks are handled by `applyGain`, so a click never lowers a whole chunk.
 */
export class LoudnessMatcher {
  private energy = 0;
  private seconds = 0;

  /** `prior` is the engine's loudness from an earlier reading, if known, used until a chunk is measured. */
  constructor(private prior: number | null = null) {}

  /** Running loudness of the chunks so far, or the prior before the first one. */
  running(): number | null {
    return this.seconds ? lufs(this.energy / this.seconds) : this.prior;
  }

  /** The gain from the chunks so far, for audio played before its chunk is complete. */
  currentGain(): number {
    const running = this.running();
    return running === null ? 1 : dbGain(TARGET_LUFS - running);
  }

  /** Records the chunk and returns the gain (linear) to apply to it with `applyGain`. */
  gainFor(samples: Float32Array, sampleRate: number): number {
    const l = integratedLoudness(samples, sampleRate);
    if (l !== null) {
      const s = samples.length / sampleRate;
      this.energy += 10 ** ((l + 0.691) / 10) * s;
      this.seconds += s;
    }
    return this.currentGain();
  }
}

const dbGain = (db: number) => 10 ** (Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, db)) / 20);

/**
 * Applies `gain` and keeps every sample within `PEAK_LIMIT` with a limiter: around a sample that
 * would exceed it, the gain dips with a 5 ms attack and recovers over 80 ms, so a click lowers a
 * few milliseconds and not the whole sentence. Voxtral's chunks peak 19 to 24 dB above their level.
 */
export function applyGain(samples: Float32Array, gain: number, sampleRate: number): Float32Array {
  if (gain === 1 && samples.every((v) => Math.abs(v) <= PEAK_LIMIT)) return samples;
  const n = samples.length;
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i]);
    env[i] = a * gain > PEAK_LIMIT ? PEAK_LIMIT / a : gain;
  }
  // Each pass lets the gain move back toward `gain` at its own rate, never above a sample's limit.
  const release = 1 - Math.exp(-1 / (0.08 * sampleRate));
  const attack = 1 - Math.exp(-1 / (0.005 * sampleRate));
  for (let i = 1; i < n; i++) env[i] = Math.min(env[i], env[i - 1] + (gain - env[i - 1]) * release);
  for (let i = n - 2; i >= 0; i--) env[i] = Math.min(env[i], env[i + 1] + (gain - env[i + 1]) * attack);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = samples[i] * env[i];
  return out;
}

/** Characters per second of ordinary narration, used to bound how long a chunk may run. */
export const NORMAL_CPS = 15;

/**
 * Longest believable speech for a chunk: 3 times its length at 15 characters per second, plus 1 s
 * for very short chunks. In the lab's 1,800 measured chunks, normal speech of 20 or more characters
 * stayed under 2.9 times; laughter and invented speech ran 3.4 to 8 times. An engine that expands
 * numbers itself gets digits and currency signs in its text; each is spoken as about a word, so it
 * counts as six characters.
 */
export function runawayLimitSeconds(text: string): number {
  const spoken = text.length + 5 * (text.match(/[\d$€£]/g)?.length ?? 0);
  return (3 * spoken) / NORMAL_CPS + 1;
}

/** Raw audio allowed before synthesis is abandoned mid-stream (edges not yet trimmed). */
export function streamLimitSeconds(text: string): number {
  return runawayLimitSeconds(text) + 2;
}

/**
 * Wall-clock time one synthesis attempt may take: 8 s plus three times the chunk's speech at 15
 * characters per second, scaled up for an engine slower than real time. In the lab a stalled Qwen3
 * spent 200 to 1,000 s on sentences of normal length after a first block in under 0.5 s, so only a
 * time limit catches it; a 63-character sentence gets 21 s. None of 1,084 normal chunks rendered at
 * load averages up to 18 exceeded the limit.
 */
export function chunkTimeLimitSeconds(text: string, realTimeFactor = 1): number {
  return 8 + (3 * text.length) / NORMAL_CPS / Math.min(1, Math.max(0.25, realTimeFactor));
}

/** Seconds an attempt may go between audio blocks before it counts as stalled: 12 s, or half the time limit for long chunks. */
export function stallSeconds(limitSeconds: number): number {
  return Math.max(12, limitSeconds / 2);
}

/**
 * Seconds heard as silence at the start and end of a trimmed chunk. The trim keeps sound within 40 dB
 * of the loudest frame, so a breath or a quiet tail stays and differs by engine; the player subtracts
 * these from the pause so every engine's pauses sound the same length.
 */
export function quietEdges(samples: Float32Array, sampleRate: number): { lead: number; tail: number } {
  const levels = frameLevels(samples, sampleRate);
  const finite = Array.from(levels).filter(Number.isFinite).sort((a, b) => a - b);
  if (!finite.length) return { lead: 0, tail: 0 };
  const th = Math.max(FLOOR_DB, finite[Math.floor(0.9 * (finite.length - 1))] - HEARD_RANGE_DB);
  let first = -1;
  let last = -1;
  for (let f = 0; f < levels.length; f++) {
    if (levels[f] >= th) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) return { lead: 0, tail: 0 };
  const total = samples.length / sampleRate;
  return { lead: first * FRAME_SECONDS, tail: Math.max(0, total - (last + 1) * FRAME_SECONDS) };
}

export interface PolishResult {
  samples: Float32Array;
  /** Heard silence at each edge, see `quietEdges`. */
  edges: { lead: number; tail: number };
  /** Speech seconds after trimming, before gain. */
  speechSeconds: number;
  tailCutSeconds: number;
  runaway: boolean;
}

/** Trims one rendered chunk and checks it against the runaway limit. Gain is applied later by the session. */
export function polishChunk(samples: Float32Array, sampleRate: number, text: string): PolishResult {
  const edged = trimEdges(samples, sampleRate);
  const tail = trimTrailingFragment(edged, sampleRate);
  const speechSeconds = tail.samples.length / sampleRate;
  return { samples: tail.samples, edges: quietEdges(tail.samples, sampleRate), speechSeconds, tailCutSeconds: tail.cutSeconds, runaway: speechSeconds > runawayLimitSeconds(text) };
}

/** A soft two-note chime (0.35 s) that stands in for a chunk that was skipped. */
export function skipCue(sampleRate: number): Float32Array {
  const n = Math.round(0.35 * sampleRate);
  const out = new Float32Array(n);
  const half = Math.floor(n / 2);
  for (let i = 0; i < n; i++) {
    const f = i < half ? 660 : 495;
    const local = i < half ? i : i - half;
    const env = Math.sin((Math.PI * local) / half) ** 2;
    out[i] = 0.08 * env * Math.sin((2 * Math.PI * f * i) / sampleRate);
  }
  return out;
}
