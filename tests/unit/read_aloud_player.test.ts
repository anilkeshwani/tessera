import { budgetMs } from '../timingBudget';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestEngine, TEST_SAMPLE_RATE, TEST_WORD_SECONDS, testSampleCount } from '@/features/readAloud/engines/testEngine';
import type { PcmEngine, SpeakerEngine, SpeakRequest } from '@/features/readAloud/engines/types';
import type { AudioOut, PlayHandle } from '@/features/readAloud/player/audioOut';
import { chunkTimeLimitSeconds, quietEdges, skipCue } from '@/features/readAloud/player/polish';
import { changeRegion, mapOffset, mapUnits, nextAfter } from '@/features/readAloud/player/reanchor';
import { gapSeconds, insertedGapSeconds } from '@/features/readAloud/player/renderChunk';
import { PcmSession, SKIPPED_NOTICE, SpeakerSession, type SessionEvents } from '@/features/readAloud/player/session';
import { stretchedLength, timeStretch } from '@/features/readAloud/player/stretch';
import type { SpokenUnit } from '@/features/readAloud/text/types';

/** An output with a clock the test moves by hand. */
class FakeOut implements AudioOut {
  t = 0;
  suspended = false;
  volume = 1;
  played: { at: number; length: number; sampleRate: number; samples: Float32Array; stopped: boolean }[] = [];
  now() {
    return this.t;
  }
  play(samples: Float32Array, sampleRate: number, at: number): PlayHandle {
    const rec = { at, length: samples.length, sampleRate, samples, stopped: false };
    this.played.push(rec);
    return { stop: () => void (rec.stopped = true) };
  }
  async suspend() {
    this.suspended = true;
  }
  async resume() {
    this.suspended = false;
  }
  setVolume(v: number) {
    this.volume = v;
  }
  close() {}
}

function unit(index: number, from: number, speech: string, extra: Partial<SpokenUnit> = {}): SpokenUnit {
  return { index, from, to: from + speech.length, display: speech, speech, kind: 'paragraph', block: index, pauseAfter: 0, ...extra };
}

/** Units laid out one per line, as in a note with one sentence per paragraph. */
function layout(sentences: string[]): { text: string; units: SpokenUnit[] } {
  let text = '';
  const units: SpokenUnit[] = [];
  sentences.forEach((s, i) => {
    units.push(unit(i, text.length, s));
    text += `${s}\n\n`;
  });
  return { text, units };
}

function recorder() {
  const log = {
    units: [] as number[], statuses: [] as string[], ended: 0, errors: [] as Error[],
    guards: [] as [string, string][], notices: [] as (string | null)[],
  };
  const events: SessionEvents = {
    unit: (i) => log.units.push(i),
    status: (s) => log.statuses.push(s),
    ended: () => log.ended++,
    error: (e) => log.errors.push(e),
    guard: (outcome, text) => log.guards.push([outcome, text]),
    notice: (message) => log.notices.push(message),
  };
  return { log, events };
}

/** Lets queued promise callbacks (synthesis) run. */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

async function startBuffered(session: PcmSession) {
  // Buffer the first chunk so these tests exercise whole-chunk scheduling.
  session.start(0);
  session.pause();
  await vi.advanceTimersByTimeAsync(1);
  session.resume();
}

/** Samples up to the last nonzero one: a played piece without its appended pause. */
function soundLength(samples: Float32Array): number {
  let n = samples.length;
  while (n > 0 && samples[n - 1] === 0) n--;
  return n;
}

/** Samples of silence the player appends after a chunk, given its sound (TEST_SAMPLE_RATE). */
function gapAfter(sound: Float32Array, pauseAfter: number, rate: number): number {
  return Math.round(insertedGapSeconds(pauseAfter, rate, quietEdges(sound, TEST_SAMPLE_RATE).tail * rate) * TEST_SAMPLE_RATE);
}

function heardStart(p: { at: number; samples: Float32Array; sampleRate: number }): number {
  return p.at + quietEdges(p.samples.subarray(0, soundLength(p.samples)), p.sampleRate).lead;
}

function heardEnd(p: { at: number; samples: Float32Array; sampleRate: number }): number {
  const n = soundLength(p.samples);
  return p.at + n / p.sampleRate - quietEdges(p.samples.subarray(0, n), p.sampleRate).tail;
}

/** Advances the fake output clock and the session timer together. */
async function advance(out: FakeOut, seconds: number, step = 0.05) {
  for (let t = 0; t < seconds - 1e-9; t += step) {
    out.t += step;
    await vi.advanceTimersByTimeAsync(step * 1000);
    await flush();
  }
}

describe('time stretch', () => {
  test('keeps the length rule at every rate', () => {
    const x = new Float32Array(24000).map((_, i) => Math.sin((2 * Math.PI * 200 * i) / 24000));
    for (const r of [0.75, 1, 1.25, 1.5, 2, 3]) expect(timeStretch(x, 24000, r).length).toBe(stretchedLength(x.length, r));
  });

  test('keeps the pitch of a pure tone at 2x', () => {
    const sr = 16000;
    const x = new Float32Array(sr).map((_, i) => Math.sin((2 * Math.PI * 250 * i) / sr));
    const y = timeStretch(x, sr, 2);
    // Count zero crossings in the steady middle: a kept pitch gives the same rate of crossings per second.
    const crossings = (a: Float32Array, from: number, to: number) => {
      let n = 0;
      for (let i = from + 1; i < to; i++) if (a[i - 1] < 0 !== a[i] < 0) n++;
      return n / ((to - from) / sr);
    };
    const before = crossings(x, 2000, 14000);
    const after = crossings(y, 1000, 7000);
    expect(Math.abs(after - before) / before).toBeLessThan(0.03);
  });

  test('has no clicks: neighboring samples of a smooth tone stay close', () => {
    const sr = 16000;
    const x = new Float32Array(sr).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 180 * i) / sr));
    const y = timeStretch(x, sr, 1.5);
    let maxJump = 0;
    for (let i = 600; i < y.length - 600; i++) maxJump = Math.max(maxJump, Math.abs(y[i] - y[i - 1]));
    // The largest step of the input itself is 2 * pi * 180 / 16000 * 0.5, about 0.035.
    expect(maxJump).toBeLessThan(0.08);
  });

  test('is fast enough for ten seconds of speech-rate audio', () => {
    const sr = 24000;
    const x = new Float32Array(sr * 10).map((_, i) => Math.sin(i / 7) * Math.sin(i / 3000));
    const t0 = performance.now();
    timeStretch(x, sr, 1.75);
    expect(performance.now() - t0).toBeLessThan(budgetMs(400));
  });
});

describe('re-anchoring after an edit', () => {
  test('finds the single changed region', () => {
    expect(changeRegion('abc', 'abc')).toBeNull();
    expect(changeRegion('hello world', 'hello brave world')).toEqual({ from: 6, toOld: 6, toNew: 12 });
    expect(changeRegion('abcdef', 'abXef')).toEqual({ from: 2, toOld: 4, toNew: 3 });
  });

  test('maps offsets around the change', () => {
    const r = changeRegion('one two three', 'one 2 three')!;
    expect(mapOffset(r, 0)).toBe(0);
    expect(mapOffset(r, 9)).toBe(7);
    expect(mapOffset(r, 5)).toBe(4);
  });

  test('keeps sentences outside the edit and drops the edited one', () => {
    const a = layout(['First sentence.', 'Second sentence.', 'Third sentence.']);
    const b = layout(['First sentence.', 'Second sentence, edited.', 'Third sentence.']);
    const m = mapUnits(a.units, b.units, a.text, b.text);
    expect([...m.map]).toEqual([0, -1, 2]);
    expect(nextAfter(a.units, b.units, m, 0)).toBe(1);
    // The sentence being read was edited: reading goes on after it.
    expect(nextAfter(a.units, b.units, m, 1)).toBe(2);
  });

  test('shifts later sentences when text is inserted above', () => {
    const a = layout(['Alpha.', 'Beta.', 'Gamma.']);
    const b = layout(['New intro.', 'Alpha.', 'Beta.', 'Gamma.']);
    const m = mapUnits(a.units, b.units, a.text, b.text);
    expect([...m.map]).toEqual([1, 2, 3]);
    expect(nextAfter(a.units, b.units, m, 1)).toBe(3);
  });

  test('a sentence typed after the current one is read next', () => {
    const a = layout(['Alpha.', 'Beta.']);
    const b = layout(['Alpha.', 'Inserted.', 'Beta.']);
    const m = mapUnits(a.units, b.units, a.text, b.text);
    expect(nextAfter(a.units, b.units, m, 0)).toBe(1);
  });
});

describe('PCM session', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const speechOf = (u: SpokenUnit) => u.speech;

  test('plays each sentence with exactly its defined gap and reports each unit', async () => {
    const { units } = layout(['One two three.', 'Four five.', 'Six seven eight nine.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const base = createTestEngine();
    const padding = { type: 'audio' as const, samples: new Float32Array(0.15 * TEST_SAMPLE_RATE), sampleRate: TEST_SAMPLE_RATE };
    const engine: PcmEngine = {
      ...base,
      async *synthesize(req) {
        yield padding;
        yield* base.synthesize(req);
        yield padding;
      },
    };
    const s = new PcmSession(engine, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    await startBuffered(s);
    await advance(out, 9 * TEST_WORD_SECONDS + units.length * 0.6 + 0.1);
    expect(out.played).toHaveLength(units.length);
    for (const [i, piece] of out.played.entries()) {
      const speech = testSampleCount(units[i].speech) + (0.02 + 0.05 - 2 * 0.01) * TEST_SAMPLE_RATE;
      expect(piece.length).toBe(speech + gapAfter(piece.samples.subarray(0, speech), 0, 1));
      expect(piece.samples.subarray(speech).every((sample) => sample === 0)).toBe(true);
      const prev = out.played[i - 1];
      // The heard pause, from the end of one sentence's sound to the start of the next, is the same every time.
      if (prev) expect(heardStart(piece) - heardEnd(prev)).toBeCloseTo(gapSeconds(0, 1), 2);
    }
    expect(log.units).toEqual([0, 1, 2]);
    expect(log.ended).toBe(1);
    s.stop();
  });

  test('synthesizes no more than two chunks ahead of playback', async () => {
    const { units } = layout(Array.from({ length: 10 }, (_, i) => `Sentence number ${i} here.`));
    const engine = createTestEngine() as ReturnType<typeof createTestEngine> & { requests: string[] };
    const out = new FakeOut();
    const s = new PcmSession(engine, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    s.start(0);
    await flush();
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    // The sentence being heard plus two ahead.
    expect(engine.requests.length).toBeLessThanOrEqual(3);
    expect(engine.requests.length).toBeGreaterThanOrEqual(2);
    s.stop();
  });

  test('stretches audio at the playback rate and scales pauses', async () => {
    const units = [unit(0, 0, 'One two three four.', { pauseAfter: 500 }), unit(1, 30, 'Five six.')];
    const out = new FakeOut();
    const s = new PcmSession(createTestEngine(), out, { units, end: 2, voice: 'tone-a', rate: 2, volume: 1, speechOf, events: recorder().events });
    await startBuffered(s);
    const speech = Math.round(testSampleCount(units[0].speech) / 2);
    // The quiet tail is measured on the source audio, so on stretched audio it matches within a frame.
    expect(Math.abs(out.played[0].length - speech - gapAfter(out.played[0].samples.subarray(0, speech), 500, 2))).toBeLessThanOrEqual(0.011 * TEST_SAMPLE_RATE);
    expect(out.played[0].samples.subarray(speech).every((sample) => sample === 0)).toBe(true);
    s.stop();
  });

  test('seek jumps to a sentence and drops what was scheduled', async () => {
    const { units } = layout(['Alpha beta.', 'Gamma delta.', 'Epsilon zeta.', 'Eta theta.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(createTestEngine(), out, { units, end: 4, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await flush();
    await advance(out, 0.1);
    const before = out.played.length;
    s.seek(3);
    await flush();
    await advance(out, 0.1);
    expect(out.played.slice(0, before).every((p) => p.stopped)).toBe(true);
    expect(log.units.at(-1)).toBe(3);
    s.stop();
  });

  test('pause suspends output and resume continues', async () => {
    const { units } = layout(['Alpha beta gamma.', 'Delta.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(createTestEngine(), out, { units, end: 2, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await flush();
    await advance(out, 0.1);
    s.pause();
    await flush();
    expect(out.suspended).toBe(true);
    expect(log.statuses.at(-1)).toBe('paused');
    s.resume();
    await flush();
    await advance(out, 0.1);
    expect(out.suspended).toBe(false);
    expect(log.statuses.at(-1)).toBe('playing');
    s.stop();
  });

  test('a rate change mid-sentence continues from the same place', async () => {
    const { units } = layout(['One two three four five six seven eight.']);
    const out = new FakeOut();
    const s = new PcmSession(createTestEngine(), out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    await startBuffered(s);
    const first = out.played[0];
    const speech = first.samples.subarray(0, soundLength(first.samples));
    const offset = Math.floor(speech.length * 0.53);
    out.t = first.at + offset / first.sampleRate;
    s.setRate(2);
    expect(out.played).toHaveLength(2);
    const second = out.played[1];
    expect(first.stopped).toBe(true);
    const remaining = timeStretch(speech.subarray(offset), first.sampleRate, 2);
    expect(Math.abs(second.length - remaining.length - gapAfter(speech, 0, 2))).toBeLessThanOrEqual(0.011 * TEST_SAMPLE_RATE);
    expect(second.samples.subarray(0, remaining.length)).toEqual(remaining);
    s.stop();
  });

  test('a rate change in the pause after a sentence does not say the sentence again', async () => {
    const { units } = layout(['One two three.', 'Four five six seven eight nine.']);
    units[0].pauseAfter = 350;
    const out = new FakeOut();
    const s = new PcmSession(createTestEngine(), out, { units, end: 2, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    await startBuffered(s);
    const first = out.played[0];
    const sound = soundLength(first.samples);
    expect(first.length).toBeGreaterThan(sound);
    // Inside the silence that follows the first sentence's speech.
    out.t = first.at + (sound + (first.length - sound) / 2) / first.sampleRate;
    const before = out.played.length;
    s.setRate(2);
    await flush();
    const again = out.played.slice(before);
    expect(again.length).toBeGreaterThan(0);
    const firstAt2 = timeStretch(first.samples.subarray(0, sound), first.sampleRate, 2);
    // What plays next is the longer second sentence.
    expect(soundLength(again[0].samples)).toBeGreaterThan(firstAt2.length * 1.5);
    s.stop();
  });

  test('an edit just after a sentence boundary keeps the sentence being heard', async () => {
    const a = layout(['Alpha beta.', 'Gamma delta.', 'Epsilon zeta.']);
    const b = layout(['Alpha beta.', 'Gamma delta.', 'Epsilon zeta, revised.']);
    const out = new FakeOut();
    const s = new PcmSession(createTestEngine(), out, { units: a.units, end: 3, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    await startBuffered(s);
    await advance(out, 0.1);
    const [first, second] = out.played;
    // The first sentence ended 0.2 s ago, so its piece is still kept; the second is being heard.
    await advance(out, first.at + first.length / first.sampleRate + 0.2 - out.t);
    expect(out.t).toBeLessThan(second.at + second.length / second.sampleRate);
    const m = mapUnits(a.units, b.units, a.text, b.text);
    s.retarget(b.units, 3, m.map, nextAfter(a.units, b.units, m, 1));
    expect(second.stopped).toBe(false);
    s.stop();
  });

  test('an edit to the sentence being read lets it finish, then reads on after it', async () => {
    const a = layout(['Alpha beta.', 'Gamma delta.', 'Epsilon zeta.']);
    const b = layout(['Alpha beta.', 'Gamma delta, revised.', 'Epsilon zeta.']);
    const engine = createTestEngine() as ReturnType<typeof createTestEngine> & { requests: string[] };
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(engine, out, { units: a.units, end: 3, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(1);
    await flush();
    await advance(out, 0.1);
    const m = mapUnits(a.units, b.units, a.text, b.text);
    s.retarget(b.units, 3, m.map, nextAfter(a.units, b.units, m, 1));
    await advance(out, 2);
    expect(engine.requests).not.toContain('Gamma delta, revised.');
    expect(log.units).toContain(2);
    expect(log.ended).toBe(1);
    s.stop();
  });

  test('an engine error stops the session with a message', async () => {
    const { units } = layout(['Fails here.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const broken = { ...createTestEngine(), async *synthesize() { throw new Error('model crashed'); } };
    const s = new PcmSession(broken, out, { units, end: 1, voice: 'x', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(log.errors.map((e) => e.message)).toEqual(['model crashed']);
  });

  test.each([
    { name: 'plays the retry', outcome: 'retried', streamedFirst: false },
    { name: 'plays a chime after two runaways', outcome: 'skipped', streamedFirst: false },
    { name: 'plays a chime even after streaming part of the first attempt', outcome: 'skipped', streamedFirst: true },
  ])('$name and reports $outcome', async ({ outcome, streamedFirst }) => {
    const text = 'One.';
    const { units } = layout([text]);
    const out = new FakeOut();
    const { log, events } = recorder();
    const base = createTestEngine();
    const attempts: (number | undefined)[] = [];
    const aborted: (number | undefined)[] = [];
    const runawayAgain = outcome === 'skipped';
    const engine: PcmEngine = {
      ...base,
      async *synthesize(req) {
        attempts.push(req.attempt);
        if (req.attempt === 0 || runawayAgain) {
          const samples = Float32Array.from({ length: 8 * TEST_SAMPLE_RATE }, (_, i) => 0.2 * Math.sin(i));
          try {
            if (streamedFirst && req.attempt === 0) {
              yield { type: 'audio', samples: samples.subarray(0, 0.4 * TEST_SAMPLE_RATE), sampleRate: TEST_SAMPLE_RATE };
            }
            yield { type: 'audio', samples, sampleRate: TEST_SAMPLE_RATE };
          } finally {
            if (req.signal.aborted) aborted.push(req.attempt);
          }
        } else {
          yield* base.synthesize(req);
        }
      },
    };
    const s = new PcmSession(engine, out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 1.5);
    expect(attempts).toEqual([0, 1]);
    expect(aborted).toEqual(runawayAgain ? [0, 1] : [0]);
    expect(log.guards).toEqual([[outcome, text]]);
    expect(out.played).toHaveLength(streamedFirst ? 2 : 1);
    if (streamedFirst) expect(out.played[0].length).toBe(0.1 * TEST_SAMPLE_RATE);
    const played = out.played.at(-1)!;
    const speechLength = runawayAgain ? 0.35 * TEST_SAMPLE_RATE : testSampleCount(text);
    // A chime carries no quiet edges, so it gets the whole pause.
    expect(played.length).toBe(speechLength + (runawayAgain ? Math.round(gapSeconds(0, 1) * TEST_SAMPLE_RATE) : gapAfter(played.samples.subarray(0, speechLength), 0, 1)));
    const speech = played.samples.subarray(0, speechLength);
    if (runawayAgain) expect(speech).toEqual(skipCue(TEST_SAMPLE_RATE));
    else expect(speech.some((sample) => Math.abs(sample) > 0.1)).toBe(true);
    expect(log.errors).toEqual([]);
    expect(log.ended).toBe(1);
    s.stop();
  });

  test('starts a slow stream before synthesis ends and schedules only trimmed audio and one gap', async () => {
    const units = [unit(0, 0, 'The engine is still producing this sentence.', { pauseAfter: 180 })];
    const out = new FakeOut();
    const { log, events } = recorder();
    const sr = TEST_SAMPLE_RATE;
    const raw = new Float32Array(1.14 * sr);
    for (let i = 0.1 * sr; i < 0.9 * sr; i++) raw[i] = 0.2 * Math.sin(2 * Math.PI * 400 * i / sr);
    let finished = false;
    const engine: PcmEngine = {
      ...createTestEngine(),
      async *synthesize() {
        yield { type: 'audio', samples: raw.subarray(0, 0.405 * sr), sampleRate: sr };
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield { type: 'audio', samples: raw.subarray(0.405 * sr, 0.65 * sr), sampleRate: sr };
        await new Promise((resolve) => setTimeout(resolve, 200));
        yield { type: 'audio', samples: raw.subarray(0.65 * sr), sampleRate: sr };
        finished = true;
      },
    };
    const s = new PcmSession(engine, out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await flush();
    await advance(out, 0.15);
    expect(finished).toBe(false);
    expect(log.statuses.at(-1)).toBe('playing');
    expect(out.played).toHaveLength(1);
    expect(out.played[0].length).toBe((0.25 + 0.02) * sr);
    await advance(out, 1.5);
    expect(finished).toBe(true);
    expect(out.played.reduce((n, piece) => n + piece.length, 0)).toBe(Math.round((0.8 + 0.02 + 0.05 + gapSeconds(180, 1)) * sr));
    for (let i = 1; i < out.played.length; i++) {
      const prev = out.played[i - 1];
      expect(out.played[i].at).toBeCloseTo(prev.at + prev.length / sr, 6);
    }
    expect(out.played.at(-1)!.samples.subarray(-Math.round(gapSeconds(180, 1) * sr)).every((sample) => sample === 0)).toBe(true);
    expect(log.units).toEqual([0]);
    expect(log.ended).toBe(1);
    expect(log.errors).toEqual([]);
    s.stop();
  });

  test('keeps the soft last syllable of a streamed sentence from a quiet engine', async () => {
    const units = [unit(0, 0, 'The engine is still producing this sentence.')];
    const out = new FakeOut();
    const { log, events } = recorder();
    const sr = TEST_SAMPLE_RATE;
    const raw = new Float32Array(1.14 * sr);
    for (let i = 0.1 * sr; i < 0.6 * sr; i++) raw[i] = 0.2 * Math.sin(2 * Math.PI * 400 * i / sr);
    // A soft ending about 33 dB below the onset, as Voxtral's quiet speech is.
    for (let i = 0.6 * sr; i < 0.9 * sr; i++) raw[i] = 0.005 * Math.sin(2 * Math.PI * 400 * i / sr);
    const base = createTestEngine();
    const engine: PcmEngine = {
      ...base,
      info: { ...base.info, loudness: -34 },
      async *synthesize() {
        yield { type: 'audio', samples: raw.subarray(0, 0.405 * sr), sampleRate: sr };
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield { type: 'audio', samples: raw.subarray(0.405 * sr), sampleRate: sr };
      },
    };
    const s = new PcmSession(engine, out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 2);
    expect(log.ended).toBe(1);
    const gap = gapSeconds(0, 1) * sr;
    expect(out.played.reduce((n, piece) => n + piece.length, 0)).toBe(Math.round((0.8 + 0.02 + 0.05) * sr + gap));
    s.stop();
  });

  test('plays the first streamed sentence of a quiet engine at its catalog loudness', async () => {
    const units = [unit(0, 0, 'The engine is still producing this sentence.')];
    const out = new FakeOut();
    const sr = TEST_SAMPLE_RATE;
    const raw = new Float32Array(sr);
    for (let i = 0; i < sr; i++) raw[i] = 0.05 * Math.sin(2 * Math.PI * 400 * i / sr);
    const base = createTestEngine();
    const engine: PcmEngine = {
      ...base,
      info: { ...base.info, id: 'quiet-engine', loudness: -30 },
      async *synthesize() {
        yield { type: 'audio', samples: raw.subarray(0, 0.5 * sr), sampleRate: sr };
        await new Promise((resolve) => setTimeout(resolve, 400));
        yield { type: 'audio', samples: raw.subarray(0.5 * sr), sampleRate: sr };
      },
    };
    const s = new PcmSession(engine, out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    s.start(0);
    await flush();
    await advance(out, 0.1);
    expect(out.played.length).toBeGreaterThan(0);
    const peak = out.played[0].samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    // -30 LUFS to the -18 target is 12 dB, about 4 times.
    expect(peak / 0.05).toBeCloseTo(10 ** (12 / 20), 1);
    s.stop();
  });

  test.each([1, 4])('restarts after helper crashes and stops after four failures (%d failures)', async (failures) => {
    const message = 'Voice engine stopped; restarting';
    const { units } = layout(['Ready.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const base = createTestEngine();
    const load = vi.fn(async () => {
      expect(log.notices.at(-1)).toBe(message);
    });
    const synthesize = vi.fn<PcmEngine['synthesize']>(async function* (req) {
      if (synthesize.mock.calls.length <= failures) throw new Error(message);
      yield* base.synthesize(req);
    });
    const s = new PcmSession({ ...base, load, synthesize }, out, { units, end: 1, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 1);
    if (failures === 1) {
      expect(load).toHaveBeenCalledTimes(1);
      expect(synthesize).toHaveBeenCalledTimes(2);
      expect(log.notices).toEqual([message, null]);
      expect(log.errors).toEqual([]);
      expect(out.played).toHaveLength(1);
      expect(out.played[0].samples.some((sample) => Math.abs(sample) > 0.1)).toBe(true);
      expect(log.ended).toBe(1);
    } else {
      expect(load).toHaveBeenCalledTimes(3);
      expect(synthesize).toHaveBeenCalledTimes(4);
      expect(log.notices).toEqual([message, message, message]);
      expect(log.errors.map((e) => e.message)).toEqual([message]);
      expect(out.played).toHaveLength(0);
      expect(log.ended).toBe(0);
    }
    s.stop();
  });
});

describe('buffering for slow engines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const speechOf = (u: SpokenUnit) => u.speech;

  /** A test engine slower than real time: each chunk arrives in quarter-second blocks, one per `blockMs`. */
  function slowEngine(blockMs: number, firstFast = true) {
    const base = createTestEngine();
    const requests: string[] = [];
    const engine: PcmEngine = {
      ...base,
      info: { ...base.info, realTimeFactor: 0.5 },
      async *synthesize(req) {
        requests.push(req.text);
        let all: Float32Array = new Float32Array(0);
        for await (const ev of base.synthesize(req)) if (ev.type === 'audio') all = ev.samples;
        const block = Math.round(0.25 * TEST_SAMPLE_RATE);
        for (let o = 0; o < all.length; o += block) {
          if (!(firstFast && requests.length === 1)) await new Promise((r) => setTimeout(r, blockMs));
          if (req.signal.aborted) return;
          yield { type: 'audio', samples: all.slice(o, o + block), sampleRate: TEST_SAMPLE_RATE };
        }
      },
    };
    return { engine, requests };
  }

  test('keeps synthesizing ahead while paused', async () => {
    const { units } = layout(Array.from({ length: 24 }, (_, i) => `Sentence number ${i} is here.`));
    const { engine, requests } = slowEngine(100);
    const out = new FakeOut();
    const s = new PcmSession(engine, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events: recorder().events });
    s.start(0);
    await advance(out, 0.5);
    s.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(requests.length).toBeGreaterThanOrEqual(20);
    s.stop();
  });

  test('an engine listed as fast that runs dry still finishes the reading', async () => {
    const { units } = layout(Array.from({ length: 8 }, (_, i) => `Short ${i}.`));
    const { engine } = slowEngine(700);
    const fast: PcmEngine = { ...engine, info: { ...engine.info, realTimeFactor: 10 } };
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(fast, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 60, 0.1);
    expect(log.statuses.filter((x) => x === 'loading').length).toBeGreaterThanOrEqual(2);
    expect(log.ended).toBe(1);
    s.stop();
  });

  test('reports a chunk that fails while catching up', async () => {
    const { units } = layout(['First one.', 'Second fails here.', 'Third one.']);
    const { engine } = slowEngine(1000);
    const failing: PcmEngine = {
      ...engine,
      async *synthesize(req) {
        if (req.text.startsWith('Second')) {
          await new Promise((r) => setTimeout(r, 3000));
          throw new Error('model crashed');
        }
        yield* engine.synthesize(req);
      },
    };
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(failing, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 15, 0.1);
    expect(log.errors.map((e) => e.message)).toEqual(['model crashed']);
    s.stop();
  });

  test('after running dry, waits for a buffer and plays whole chunks instead of streamed pieces', async () => {
    const { units } = layout(['First one.', 'Second sentence is slow to come.', 'Third one here.']);
    const { engine } = slowEngine(1000);
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(engine, out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await advance(out, 30, 0.1);
    expect(log.ended).toBe(1);
    expect(log.statuses).toEqual(['loading', 'playing', 'loading', 'playing']);
    // The first chunk may stream; each later chunk is one piece.
    const later = out.played.filter((p) => p.at > 0.5);
    expect(later).toHaveLength(2);
    s.stop();
  });
});

describe('stalled synthesis', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const speechOf = (u: SpokenUnit) => u.speech;

  test.each([
    { name: 'never sends audio', partial: false },
    { name: 'stops sending audio partway', partial: true },
  ])('skips a sentence whose engine $name, within its time limit, restarts a helper and reads on', async ({ partial }) => {
    const stuck = 'This sentence never finishes.';
    const { units } = layout([stuck, 'Next one.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const base = createTestEngine();
    const calls: string[] = [];
    const info = { ...base.info, runtime: 'helper' as const };
    const unload = vi.fn(async () => {});
    const load = vi.fn(async () => {});
    const engine: PcmEngine = {
      ...base,
      info,
      load,
      unload,
      async *synthesize(req) {
        calls.push(req.text);
        if (req.text === stuck) {
          if (partial) yield { type: 'audio', samples: new Float32Array(0.2 * TEST_SAMPLE_RATE).fill(0.2), sampleRate: TEST_SAMPLE_RATE };
          // A stalled model: it ignores the abort signal and never yields again.
          await new Promise(() => {});
        }
        yield* base.synthesize(req);
      },
    };
    const s = new PcmSession(engine, out, { units, end: 2, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    const limit = chunkTimeLimitSeconds(stuck, 1);
    expect(limit).toBeLessThan(15);
    await advance(out, limit + 3, 0.25);
    expect(log.guards).toEqual([['timedOut', stuck]]);
    expect(log.notices).toContain(SKIPPED_NOTICE);
    expect(unload).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([stuck, 'Next one.']);
    await advance(out, 2, 0.25);
    expect(log.errors).toEqual([]);
    expect(log.ended).toBe(1);
    s.stop();
  });
});

describe('speaker session', () => {
  function fakeSpeaker() {
    const spoken: { text: string; rate: number }[] = [];
    let finish: (() => void) | null = null;
    const engine: SpeakerEngine = {
      kind: 'speaker',
      info: { id: 'fake', name: 'Fake', description: '', runtime: 'renderer', output: 'speaker', voices: [], files: [], license: { id: 'x', summary: '' }, chunking: { kind: 'sentence' }, usesContext: false, normalize: true },
      async load() {},
      async unload() {},
      async voices() {
        return [];
      },
      speak(req: SpeakRequest) {
        spoken.push({ text: req.text, rate: req.rate });
        return new Promise<void>((resolve) => {
          finish = resolve;
          req.signal.addEventListener('abort', () => resolve());
        });
      },
    };
    return { engine, spoken, end: () => finish?.() };
  }

  test('speaks each sentence in turn and restarts the sentence on pause and resume', async () => {
    const { units } = layout(['One.', 'Two.', 'Three.']);
    const f = fakeSpeaker();
    const { log, events } = recorder();
    const s = new SpeakerSession(f.engine, { units, end: 3, voice: '', rate: 1, volume: 1, speechOf: (u) => u.speech, events });
    s.start(0);
    await flush();
    f.end();
    await flush();
    expect(f.spoken.map((x) => x.text)).toEqual(['One.', 'Two.']);
    s.pause();
    s.resume();
    await flush();
    expect(f.spoken.map((x) => x.text)).toEqual(['One.', 'Two.', 'Two.']);
    s.setRate(1.5);
    await flush();
    expect(f.spoken.at(-1)).toEqual({ text: 'Two.', rate: 1.5 });
    f.end();
    await flush();
    f.end();
    await flush();
    expect(log.ended).toBe(1);
    expect(log.units).toEqual([0, 1, 1, 1, 2]);
  });
});
