import type { EngineInfo, PcmEngine, SynthEvent, SynthRequest, VoiceInfo, WordTiming } from './types';

/**
 * A deterministic engine for automated tests: a short tone per word, with exact durations and word
 * timings. It never appears in settings unless tests turn it on.
 */

export const TEST_SAMPLE_RATE = 8000;
/** Seconds of tone per word. */
export const TEST_WORD_SECONDS = 0.12;

const VOICES: VoiceInfo[] = [
  { id: 'tone-a', name: 'Tone A', lang: 'en-US', description: 'A 440 Hz tone per word' },
  { id: 'tone-b', name: 'Tone B', lang: 'en-GB', description: 'A 330 Hz tone per word' },
];

export const TEST_ENGINE_INFO: EngineInfo = {
  id: 'test-tones',
  name: 'Test tones',
  description: 'Tones with exact timings, for automated tests.',
  runtime: 'renderer',
  output: 'pcm',
  voices: VOICES,
  files: [],
  license: { id: 'GPL-3.0', summary: 'Part of Tessera.' },
  chunking: { kind: 'sentence' },
  usesContext: false,
  normalize: true,
  sampleRate: TEST_SAMPLE_RATE,
  hidden: true,
};

/** Word ranges of `text`, split on whitespace. */
export function wordRanges(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const re = /\S+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ from: m.index, to: m.index + m[0].length });
  return out;
}

/** Samples the test engine produces for `text`. */
export function testSampleCount(text: string): number {
  return wordRanges(text).length * Math.round(TEST_WORD_SECONDS * TEST_SAMPLE_RATE);
}

export function createTestEngine(): PcmEngine {
  /** Requests seen, for tests that check what the player sent. */
  const log: string[] = [];
  const engine: PcmEngine & { requests: string[] } = {
    kind: 'pcm',
    info: TEST_ENGINE_INFO,
    requests: log,
    async load() {},
    async unload() {},
    async voices() {
      return VOICES;
    },
    async *synthesize(req: SynthRequest): AsyncIterable<SynthEvent> {
      log.push(req.text);
      const words = wordRanges(req.text);
      const per = Math.round(TEST_WORD_SECONDS * TEST_SAMPLE_RATE);
      const freq = req.voice === 'tone-b' ? 330 : 440;
      const timings: WordTiming[] = [];
      for (let w = 0; w < words.length; w++) {
        if (req.signal.aborted) return;
        const block = new Float32Array(per);
        // A gap at each end of the word keeps words audibly apart.
        const edge = Math.round(per * 0.1);
        for (let i = edge; i < per - edge; i++) block[i] = 0.2 * Math.sin((2 * Math.PI * freq * i) / TEST_SAMPLE_RATE);
        timings.push({ ...words[w], start: w * TEST_WORD_SECONDS, end: (w + 1) * TEST_WORD_SECONDS });
        yield { type: 'audio', samples: block, sampleRate: TEST_SAMPLE_RATE };
        await Promise.resolve();
      }
      yield { type: 'words', words: timings };
    },
  };
  return engine;
}
