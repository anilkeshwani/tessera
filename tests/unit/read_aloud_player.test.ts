import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestEngine, TEST_SAMPLE_RATE, TEST_WORD_SECONDS, testSampleCount } from '@/features/readAloud/engines/testEngine';
import type { SpeakerEngine, SpeakRequest } from '@/features/readAloud/engines/types';
import type { AudioOut, PlayHandle } from '@/features/readAloud/player/audioOut';
import { changeRegion, mapOffset, mapUnits, nextAfter } from '@/features/readAloud/player/reanchor';
import { PcmSession, SpeakerSession, type SessionEvents } from '@/features/readAloud/player/session';
import { stretchedLength, timeStretch } from '@/features/readAloud/player/stretch';
import type { SpokenUnit } from '@/features/readAloud/text/types';

/** An output with a clock the test moves by hand. */
class FakeOut implements AudioOut {
  t = 0;
  suspended = false;
  volume = 1;
  played: { at: number; length: number; sampleRate: number; stopped: boolean }[] = [];
  now() {
    return this.t;
  }
  play(samples: Float32Array, sampleRate: number, at: number): PlayHandle {
    const rec = { at, length: samples.length, sampleRate, stopped: false };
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
  const log: { units: number[]; statuses: string[]; ended: number; errors: Error[] } = { units: [], statuses: [], ended: 0, errors: [] };
  const events: SessionEvents = {
    unit: (i) => log.units.push(i),
    status: (s) => log.statuses.push(s),
    ended: () => log.ended++,
    error: (e) => log.errors.push(e),
  };
  return { log, events };
}

/** Lets queued promise callbacks (synthesis) run. */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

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
    expect(performance.now() - t0).toBeLessThan(400);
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

  test('plays sentences back to back with no gap and reports each unit', async () => {
    const { units } = layout(['One two three.', 'Four five.', 'Six seven eight nine.']);
    const out = new FakeOut();
    const { log, events } = recorder();
    const s = new PcmSession(createTestEngine(), out, { units, end: units.length, voice: 'tone-a', rate: 1, volume: 1, speechOf, events });
    s.start(0);
    await flush();
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    expect(out.played.length).toBeGreaterThanOrEqual(2);
    // Each piece starts exactly where the previous one ends.
    for (let i = 1; i < out.played.length; i++) {
      const prev = out.played[i - 1];
      expect(out.played[i].at).toBeCloseTo(prev.at + prev.length / prev.sampleRate, 6);
    }
    expect(out.played[0].length).toBe(testSampleCount('One two three.'));
    await advance(out, 9 * TEST_WORD_SECONDS + 0.5);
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
    s.start(0);
    await flush();
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    const speech = Math.round(testSampleCount('One two three four.') / 2);
    expect(out.played[0].length).toBe(speech + Math.round(0.25 * TEST_SAMPLE_RATE));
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
    s.start(0);
    await flush();
    await advance(out, 0.1);
    const first = out.played[0];
    // Half of the sentence has played.
    const half = first.at + first.length / first.sampleRate / 2;
    await advance(out, half - out.t);
    s.setRate(2);
    const second = out.played.at(-1)!;
    expect(first.stopped).toBe(true);
    const remaining = first.length - Math.round((out.t - first.at) * first.sampleRate);
    expect(Math.abs(second.length - remaining / 2)).toBeLessThan(TEST_SAMPLE_RATE * 0.06);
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
