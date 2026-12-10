import { describe, expect, it } from 'vitest';
import { catalogEntry } from '@/features/readAloud/engines/catalog';
import { createPhononEngine, phononVoices, type PhononDeps, type PhononModel, type PhononRuntime } from '@/features/readAloud/engines/phonon/engine';
import type { SynthEvent } from '@/features/readAloud/engines/types';

const info = catalogEntry('phonon')!;
const BASE = 'app://tessera/read-aloud-model/phonon/';
const VOICES = [
  '{"filename": "voices/bXwrkHhURL1VFJdG.safetensors", "name": "Hadley", "language": "en"}',
  '{"filename": "voices/NbpkqMVS3CJeq2j8.safetensors", "name": "Zoey", "language": "en"}',
  '{"filename": "voices/aaaa.safetensors", "name": "Elodie-Rose", "language": "en"}',
  '{"filename": "../../outside.safetensors", "name": "Alfie", "language": "en"}',
  '{"filename": "https://example.com/voices/x.safetensors", "name": "Bryony", "language": "en"}',
  '{"filename": "voices/unknown.safetensors", "name": "Not in the catalog", "language": "en"}',
  'not json',
  '',
].join('\n');

const FRAME = 1920;

interface Fake {
  deps: PhononDeps;
  starts: { model: PhononModel; voice: string }[];
  streams: { text: string; voice: string }[];
  fetched: string[];
  disposed: number;
  /** Frames each stream yields, or a number of frames after which it throws. */
  frames: number;
  failAfter: number | null;
  /** Resolves the pending frame of a stream that waits. */
  gate: (() => void) | null;
  wait: boolean;
}

function fake(): Fake {
  const f: Fake = { starts: [], streams: [], fetched: [], disposed: 0, frames: 10, failAfter: null, gate: null, wait: false, deps: null as unknown as PhononDeps };
  const runtime = (): PhononRuntime => ({
    sampleRate: 24000,
    stream(text, { voice, signal }) {
      f.streams.push({ text, voice });
      return (async function* () {
        for (let i = 0; i < f.frames; i++) {
          if (signal.aborted) return;
          if (f.failAfter === i) throw new Error('phonon-tts worker failed: out of memory');
          if (f.wait) {
            await new Promise<void>((resolve) => {
              f.gate = resolve;
              signal.addEventListener('abort', () => resolve(), { once: true });
            });
            if (signal.aborted) return;
          }
          yield new Float32Array(FRAME).fill(i + 1);
        }
      })();
    },
    dispose() {
      f.disposed++;
    },
  });
  f.deps = {
    modelBase: BASE,
    fetchText: async (url) => {
      f.fetched.push(url);
      return VOICES;
    },
    start: async (model, voice, onProgress) => {
      f.starts.push({ model, voice });
      onProgress?.({ file: 'weights', loaded: 32, total: 64 });
      return runtime();
    },
  };
  return f;
}

async function collect(events: AsyncIterable<SynthEvent>): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for await (const ev of events) if (ev.type === 'audio') out.push(ev.samples);
  return out;
}

describe('phononVoices', () => {
  const { model, voices } = phononVoices(info, VOICES, BASE);

  it('maps catalog voices to the files the downloaded list names', () => {
    expect(model.voices.Hadley).toBe(`${BASE}phonon-voices/voices/bXwrkHhURL1VFJdG.safetensors`);
    expect(model.voices.Zoey).toBe(`${BASE}phonon-voices/voices/NbpkqMVS3CJeq2j8.safetensors`);
    expect(model.voices['Elodie-Rose']).toBe(`${BASE}phonon-voices/voices/aaaa.safetensors`);
    expect(model.voices.default).toBe(`${BASE}phonon-31m-en/default-voice.safetensors`);
  });

  it('drops voices with no file, with a file outside the voices folder, or unknown to the catalog', () => {
    expect(voices.map((v) => v.id)).toEqual(['Hadley', 'default', 'Elodie-Rose', 'Zoey']);
    expect(Object.keys(model.voices).sort()).toEqual(['Elodie-Rose', 'Hadley', 'Zoey', 'default']);
  });

  it('points every model file at the app origin and reads Hadley by default', () => {
    expect(model.weights.q8).toBe(`${BASE}phonon-31m-en/model.q8.gguf`);
    expect(model.tokenizer).toBe(`${BASE}phonon-31m-en/tokenizer.json`);
    expect(model.config).toBe(`${BASE}phonon-31m-en/config.json`);
    expect(model.defaultVoice).toBe('Hadley');
    for (const url of [model.weights.q8, model.tokenizer, model.config, ...Object.values(model.voices)]) expect(url.startsWith(BASE)).toBe(true);
  });

  it('fails when the list names no known voice and there is no default', () => {
    expect(() => phononVoices({ ...info, voices: info.voices.filter((v) => v.id !== 'default') }, 'not json', BASE)).toThrow(/no known voice/);
  });
});

describe('the Phonon engine', () => {
  it('loads once, reports progress and lists the mapped voices', async () => {
    const f = fake();
    const engine = createPhononEngine(info, f.deps);
    const progress: (number | null)[] = [];
    await Promise.all([engine.load((p) => progress.push(p.fraction)), engine.load()]);
    await engine.load();
    expect(f.starts).toHaveLength(1);
    expect(f.fetched).toEqual([`${BASE}phonon-voices/voices.jsonl`]);
    expect(progress).toEqual([0.5]);
    expect((await engine.voices()).map((v) => v.id)).toEqual(['Hadley', 'default', 'Elodie-Rose', 'Zoey']);
  });

  it('streams every sample in order: the first blocks at once, later ones joined', async () => {
    const f = fake();
    f.frames = 20;
    const engine = createPhononEngine(info, f.deps);
    await engine.load();
    const blocks = await collect(engine.synthesize({ text: 'Hello there.', voice: 'Zoey', signal: new AbortController().signal }));
    expect(f.streams).toEqual([{ text: 'Hello there.', voice: 'Zoey' }]);
    // 80 ms frames one by one for the first 0.48 s, then four at a time, then the rest.
    expect(blocks.map((b) => b.length / FRAME)).toEqual([1, 1, 1, 1, 1, 1, 4, 4, 4, 2]);
    const all = blocks.flatMap((b) => [...b]);
    expect(all).toHaveLength(20 * FRAME);
    for (let i = 0; i < 20; i++) expect(all[i * FRAME + 7]).toBe(i + 1);
  });

  it('reads an unknown voice with the default one and warms up a reload with the last voice', async () => {
    const f = fake();
    const engine = createPhononEngine(info, f.deps);
    await collect(engine.synthesize({ text: 'One.', voice: 'Nobody', signal: new AbortController().signal }));
    expect(f.streams[0].voice).toBe('Hadley');
    await collect(engine.synthesize({ text: 'Two.', voice: 'Zoey', signal: new AbortController().signal }));
    await engine.unload();
    expect(f.disposed).toBe(1);
    await engine.load();
    expect(f.starts.map((s) => s.voice)).toEqual(['Hadley', 'Zoey']);
  });

  it('ends without an error or more audio when the request is aborted', async () => {
    const f = fake();
    f.wait = true;
    const engine = createPhononEngine(info, f.deps);
    await engine.load();
    const ctrl = new AbortController();
    const got: number[] = [];
    const reading = (async () => {
      for await (const ev of engine.synthesize({ text: 'A long sentence.', voice: 'Hadley', signal: ctrl.signal })) if (ev.type === 'audio') got.push(ev.samples.length);
    })();
    await new Promise((r) => setTimeout(r, 5));
    f.gate?.();
    await new Promise((r) => setTimeout(r, 5));
    ctrl.abort();
    await reading;
    expect(got).toEqual([FRAME]);
    expect(f.disposed).toBe(0);
  });

  it('starts nothing for a request that was aborted before it began', async () => {
    const f = fake();
    const engine = createPhononEngine(info, f.deps);
    await engine.load();
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await collect(engine.synthesize({ text: 'Never.', voice: 'Hadley', signal: ctrl.signal }))).toEqual([]);
    expect(f.streams).toEqual([]);
  });

  it('drops a worker that failed and starts a new one for the next request', async () => {
    const f = fake();
    const engine = createPhononEngine(info, f.deps);
    await engine.load();
    f.failAfter = 2;
    await expect(collect(engine.synthesize({ text: 'Breaks.', voice: 'Hadley', signal: new AbortController().signal }))).rejects.toThrow(/worker failed/);
    expect(f.disposed).toBe(1);
    f.failAfter = null;
    const blocks = await collect(engine.synthesize({ text: 'Works again.', voice: 'Hadley', signal: new AbortController().signal }));
    expect(blocks.reduce((n, b) => n + b.length, 0)).toBe(10 * FRAME);
    expect(f.starts).toHaveLength(2);
  });

  it('does not keep a worker whose load finished after an unload', async () => {
    const f = fake();
    let release!: () => void;
    const start = f.deps.start;
    f.deps.start = async (...args) => {
      await new Promise<void>((r) => (release = r));
      return start(...args);
    };
    const engine = createPhononEngine(info, f.deps);
    const loading = engine.load();
    await new Promise((r) => setTimeout(r, 5));
    await engine.unload();
    release();
    await expect(loading).rejects.toThrow(/unloaded/);
    expect(f.disposed).toBe(1);
  });
});
