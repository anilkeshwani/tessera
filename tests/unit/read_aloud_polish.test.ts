import { describe, expect, it, vi } from 'vitest';
import {
  applyGain, integratedLoudness, LoudnessMatcher, runawayLimitSeconds, trimEdges, trimTrailingFragment,
} from '@/features/readAloud/player/polish';
import { renderChunk, withGain } from '@/features/readAloud/player/renderChunk';

const SR = 24000;

function trailingWord(gap: number, amplitude: number) {
  const body = 1.5 * SR;
  const word = Math.round((1.5 + gap) * SR);
  const samples = new Float32Array(word + 0.3 * SR);
  for (let i = 0; i < body; i++) samples[i] = 0.2 * Math.sin(2 * Math.PI * 200 * i / SR);
  for (let i = word; i < samples.length; i++) samples[i] = amplitude * Math.sin(2 * Math.PI * 300 * i / SR);
  return samples;
}

describe('edge and fragment trimming', () => {
  it('leaves short pads around speech and fades the cuts to zero', () => {
    const samples = new Float32Array(3 * SR).fill(0.0001);
    samples.fill(0.25, SR, 2 * SR);
    const trimmed = trimEdges(samples, SR);
    const lead = 0.02 * SR;
    const trail = 0.05 * SR;
    const fade = 0.005 * SR;
    expect(trimmed).toHaveLength(lead + SR + trail);
    expect(trimmed.subarray(lead, lead + SR)).toEqual(samples.subarray(SR, 2 * SR));
    expect(trimmed[lead - 1]).toBe(samples[SR - 1]);
    expect(trimmed[lead + SR]).toBe(samples[2 * SR]);
    expect(trimmed[0]).toBe(0);
    expect(trimmed.at(-1)).toBe(0);
    expect(trimmed[fade / 2]).toBeCloseTo(0.00005, 8);
    expect(trimmed.at(-1 - fade / 2)).toBeCloseTo(0.00005, 8);
    expect(trimmed[fade]).toBe(samples[0]);
    expect(trimmed.at(-1 - fade)).toBe(samples[0]);
  });

  it('cuts a quiet 0.3 s fragment after a 0.4 s pause', () => {
    const samples = trailingWord(0.4, 0.04);
    const result = trimTrailingFragment(samples, SR);
    expect(result.samples).toHaveLength(1.55 * SR);
    expect(result.samples.subarray(0.005 * SR, 1.5 * SR)).toEqual(samples.subarray(0.005 * SR, 1.5 * SR));
    expect(result.cutSeconds).toBeCloseTo(0.65, 6);
  });

  it.each([
    [0.4, 0.2],
    [0.15, 0.04],
  ])('keeps a final word after a %s s gap at amplitude %s', (gap, amplitude) => {
    const samples = trailingWord(gap, amplitude);
    const result = trimTrailingFragment(samples, SR);
    expect(result.cutSeconds).toBe(0);
    expect(result.samples).toEqual(samples);
  });
});

describe('loudness measurement and matching', () => {
  it.each([24000, 44100])('measures a 1 kHz sine at %d Hz within 0.5 LU', (sampleRate) => {
    const tone = Float32Array.from({ length: 2 * sampleRate }, (_, i) => 0.1 * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
    // A full-scale 997 Hz sine is -3.01 LUFS. One tenth of its amplitude subtracts 20 LU.
    const expected = -3.01 + 20 * Math.log10(0.1);
    const measured = integratedLoudness(tone, sampleRate);
    expect(measured).not.toBeNull();
    expect(Math.abs(measured! - expected)).toBeLessThanOrEqual(0.5);
  });

  it('returns null for silence', () => {
    expect(integratedLoudness(new Float32Array(SR), SR)).toBeNull();
  });

  it('brings two engines 12 dB apart within 1 dB after four chunks', () => {
    const speech = Float32Array.from({ length: 8 * SR }, (_, i) => {
      const t = i / SR;
      const envelope = Math.sin(Math.PI * 3 * t) ** 2;
      return envelope * (Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 540 * t));
    });
    const quiet = withGain(speech, 10 ** ((-21 - integratedLoudness(speech, SR)!) / 20));
    const loud = withGain(quiet, 10 ** (12 / 20));
    expect(integratedLoudness(loud, SR)! - integratedLoudness(quiet, SR)!).toBeCloseTo(12, 3);

    const settled = [quiet, loud].map((input) => {
      const matcher = new LoudnessMatcher();
      let gain = 1;
      for (let i = 0; i < 4; i++) {
        gain = matcher.gainFor(input, SR);
        expect(applyGain(input, gain, SR).every((sample) => Math.abs(sample) <= 0.95)).toBe(true);
      }
      return integratedLoudness(applyGain(input, gain, SR), SR)!;
    });
    expect(Math.abs(settled[0] - settled[1])).toBeLessThan(1);
    for (const level of settled) expect(Math.abs(level + 18)).toBeLessThan(1);
  });

  it('limits a click without lowering the rest of the chunk', () => {
    const samples = Float32Array.from({ length: SR }, (_, i) => 0.01 * Math.sin(2 * Math.PI * 300 * i / SR));
    samples[SR / 2] = -1;
    const matcher = new LoudnessMatcher(-35);
    expect(matcher.currentGain()).toBeGreaterThan(1);
    const gain = matcher.gainFor(samples, SR);
    expect(gain).toBeGreaterThan(5);
    const out = applyGain(samples, gain, SR);
    expect(out.every((sample) => Math.abs(sample) <= 0.95)).toBe(true);
    // 100 ms before the click the full gain applies, and 400 ms after it is back within 1%.
    const ratio = (i: number) => out[i] / samples[i];
    const near = (at: number) => {
      let i = Math.round(at);
      while (Math.abs(samples[i]) < 0.005) i++;
      return i;
    };
    expect(ratio(near(SR / 2 - SR / 10))).toBeCloseTo(gain, 2);
    expect(ratio(near(SR / 2 + 0.4 * SR)) / gain).toBeGreaterThan(0.99);
  });

  it('starts from the engine loudness of an earlier reading, or no gain before any', () => {
    expect(new LoudnessMatcher().currentGain()).toBe(1);
    expect(new LoudnessMatcher(-24).currentGain()).toBeCloseTo(2, 1);
    const matcher = new LoudnessMatcher(-24);
    const quiet = Float32Array.from({ length: 2 * SR }, (_, i) => 0.05 * Math.sin(2 * Math.PI * 300 * i / SR));
    // Once a chunk is measured, the prior no longer counts.
    const gain = matcher.gainFor(quiet, SR);
    expect(20 * Math.log10(gain)).toBeCloseTo(-18 - integratedLoudness(quiet, SR)!, 3);
  });
});

describe('render guard', () => {
  it.each(['', 'One.', 'A longer sentence without digits.'])('allows three times the narration duration plus one second for %j', (text) => {
    expect(runawayLimitSeconds(text)).toBeCloseTo(3 * text.length / 15 + 1, 10);
  });

  it('allows a digit or currency sign the time of a spoken word', () => {
    // NeuTTS, which reads numbers itself, takes about 7 s over these 26 characters.
    expect(runawayLimitSeconds('Revenue was $1,234,567.89.')).toBeCloseTo(3 * (26 + 5 * 10) / 15 + 1, 10);
  });

  it('skips synthesis for text without letters or numbers', async () => {
    const synthesize = vi.fn();
    const result = await renderChunk(synthesize, ' …!? 🪶\n', new AbortController().signal, SR);
    expect(synthesize).not.toHaveBeenCalled();
    expect(result.samples).toHaveLength(0);
    expect(result).toMatchObject({ sampleRate: SR, words: [], guard: 'ok', rawSeconds: 0 });
  });

  const tone = (seconds: number, amp: number) => Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / SR));
  const engineOf = (takes: Float32Array[]) => {
    let n = 0;
    return async function* (_text: string, attempt: number) {
      n++;
      yield { type: 'audio' as const, samples: takes[Math.min(attempt, takes.length - 1)], sampleRate: SR };
    };
  };

  it('waits the whole time limit for an engine that sends a long chunk in one block', async () => {
    vi.useFakeTimers();
    try {
      const text = 'A long sentence that a busy machine takes a while to synthesize in one piece, as Ming does.';
      const slow = async function* () {
        await new Promise((r) => setTimeout(r, 15_000));
        yield { type: 'audio' as const, samples: tone(4, 0.3), sampleRate: SR };
      };
      const done = renderChunk(slow, text, new AbortController().signal, SR);
      await vi.advanceTimersByTimeAsync(16_000);
      expect((await done).guard).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('synthesizes again when a chunk check finds the first take suspect, and keeps a clean second take', async () => {
    const check = vi.fn(async (samples: Float32Array) => (samples.some((v) => v > 0.3) ? 'laughter' : null));
    const result = await renderChunk(engineOf([tone(1, 0.5), tone(1, 0.2)]), 'One two three four.', new AbortController().signal, SR, undefined, 1, check);
    expect(check).toHaveBeenCalledTimes(2);
    expect(result.guard).toBe('retried');
    expect(result.suspect).toBe('laughter');
  });

  it('keeps the second take when both are suspect and reports it', async () => {
    const check = vi.fn(async () => 'invented');
    const result = await renderChunk(engineOf([tone(1, 0.5), tone(1, 0.2)]), 'One two three four.', new AbortController().signal, SR, undefined, 1, check);
    expect(result.guard).toBe('suspect');
    expect(result.samples.length).toBeGreaterThan(0.9 * SR);
  });
});
