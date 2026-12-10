import type { EngineInfo, LoadProgress, PcmEngine, SynthEvent, SynthRequest, VoiceInfo } from '../types';

/**
 * Phonon on WebAssembly: the maker's `phonon-tts` package runs the model in a Web Worker on one
 * thread. The package and the model files load from the app's own origin, and nothing here names
 * another host. See docs/READ_ALOUD.md, "Phonon in the app window".
 */

declare const __PHONON_DIR__: string;

/** Where the main process serves an installed engine's verified model files. */
export const MODEL_ROUTE = '/read-aloud-model/';

/** The checkpoint's files as URLs, in the shape `PhononTTS.load` takes. */
export interface PhononModel {
  weights: { q8: string };
  tokenizer: string;
  config: string;
  voices: Record<string, string>;
  defaultVoice: string;
}

/** The part of a loaded `PhononTTS` the engine uses. */
export interface PhononRuntime {
  readonly sampleRate: number;
  /** 80 ms blocks of mono PCM. Aborting the signal ends the iteration without an error. */
  stream(text: string, options: { voice: string; signal: AbortSignal }): AsyncIterable<Float32Array>;
  dispose(): void;
}

export interface PhononLoadProgress {
  file: string;
  loaded: number;
  total: number | null;
}

/** Starts the worker and loads the model with one voice ready. Tests pass a fake. */
export type StartPhonon = (model: PhononModel, voice: string, onProgress?: (p: PhononLoadProgress) => void) => Promise<PhononRuntime>;

export interface PhononDeps {
  /** Folder URL of the installed model files, ending in a slash. */
  modelBase: string;
  fetchText(url: string): Promise<string>;
  start: StartPhonon;
}

const MODEL_DIR = 'phonon-31m-en/';
const VOICES_DIR = 'phonon-voices/';
const VOICE_FILE = /^voices\/[A-Za-z0-9_-]+\.safetensors$/;

/**
 * The catalog's voices that the downloaded voice list names, each with the URL of its file. A line
 * of `voices.jsonl` is `{ "name": "Zoey", "filename": "voices/<id>.safetensors", ... }`.
 */
export function phononVoices(info: EngineInfo, voicesJsonl: string, base: string): { model: PhononModel; voices: VoiceInfo[] } {
  const files = new Map<string, string>();
  for (const line of voicesJsonl.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as { name?: unknown; filename?: unknown };
      if (typeof v.name === 'string' && typeof v.filename === 'string' && VOICE_FILE.test(v.filename)) files.set(v.name.toLowerCase(), v.filename);
    } catch {
      // A line that is not JSON names no voice.
    }
  }
  const urls: Record<string, string> = {};
  const voices: VoiceInfo[] = [];
  for (const v of info.voices) {
    const file = v.id === 'default' ? `${MODEL_DIR}default-voice.safetensors` : files.has(v.id.toLowerCase()) ? VOICES_DIR + files.get(v.id.toLowerCase())! : null;
    if (!file) continue;
    urls[v.id] = base + file;
    voices.push(v);
  }
  if (!voices.length) throw new Error('The downloaded voice list names no known voice');
  return {
    model: { weights: { q8: `${base}${MODEL_DIR}model.q8.gguf` }, tokenizer: `${base}${MODEL_DIR}tokenizer.json`, config: `${base}${MODEL_DIR}config.json`, voices: urls, defaultVoice: voices[0].id },
    voices,
  };
}

/** Blocks go out one by one until this much audio was sent, so the first sound is not held up. */
const EAGER_SECONDS = 0.48;
/** After that, blocks are joined to about this length, so the player wakes a few times a second. */
const BLOCK_SECONDS = 0.32;

export function createPhononEngine(info: EngineInfo, deps: PhononDeps = defaultDeps(info.id)): PcmEngine {
  /** The voice of the last request, so a reload warms up with it. */
  let lastVoice: string | undefined;
  let runtime: PhononRuntime | null = null;
  let loading: Promise<PhononRuntime> | null = null;
  let model: PhononModel | null = null;
  let voices: VoiceInfo[] = info.voices;
  /** Counts unloads, so a load that finishes after one does not keep its worker. */
  let gen = 0;

  const load = (onProgress?: (p: LoadProgress) => void): Promise<PhononRuntime> => {
    if (runtime) return Promise.resolve(runtime);
    if (loading) return loading;
    const mine = gen;
    const pending = (async () => {
      const mapped = phononVoices(info, await deps.fetchText(`${deps.modelBase}${VOICES_DIR}voices.jsonl`), deps.modelBase);
      const voice = lastVoice && mapped.model.voices[lastVoice] ? lastVoice : mapped.model.defaultVoice;
      const started = await deps.start(mapped.model, voice, (p) => {
        if (p.file === 'weights') onProgress?.({ fraction: p.total ? p.loaded / p.total : null, message: `Loading ${info.name}` });
      });
      if (mine !== gen) {
        started.dispose();
        throw new Error(`${info.name} was unloaded while it loaded`);
      }
      model = mapped.model;
      voices = mapped.voices;
      runtime = started;
      return started;
    })();
    loading = pending;
    void pending.catch(() => {}).then(() => {
      if (loading === pending) loading = null;
    });
    return pending;
  };

  return {
    kind: 'pcm',
    info,
    async load(onProgress) {
      await load(onProgress);
    },
    async unload() {
      gen++;
      const r = runtime;
      runtime = null;
      loading = null;
      r?.dispose();
    },
    async voices() {
      return voices;
    },
    async *synthesize(req: SynthRequest): AsyncIterable<SynthEvent> {
      // A worker that died took the model with it: the next request starts a new one.
      const tts = await load();
      if (req.signal.aborted) return;
      const voice = model!.voices[req.voice] ? req.voice : model!.defaultVoice;
      lastVoice = voice;
      const sampleRate = tts.sampleRate;
      let sent = 0;
      let held: Float32Array[] = [];
      let heldSamples = 0;
      const join = (): SynthEvent => {
        const samples = held.length === 1 ? held[0] : new Float32Array(heldSamples);
        if (held.length > 1) {
          let at = 0;
          for (const h of held) {
            samples.set(h, at);
            at += h.length;
          }
        }
        sent += heldSamples;
        held = [];
        heldSamples = 0;
        return { type: 'audio', samples, sampleRate };
      };
      try {
        for await (const pcm of tts.stream(req.text, { voice, signal: req.signal })) {
          if (req.signal.aborted) return;
          held.push(pcm);
          heldSamples += pcm.length;
          if (sent < EAGER_SECONDS * sampleRate || heldSamples >= BLOCK_SECONDS * sampleRate) yield join();
        }
      } catch (err) {
        if (req.signal.aborted) return;
        if (runtime === tts) {
          runtime = null;
          tts.dispose();
        }
        throw err;
      }
      if (heldSamples && !req.signal.aborted) yield join();
    },
  };
}

/** Loads the package from its own folder beside the app's chunks and starts it on one CPU thread. */
const startPackage: StartPhonon = async (model, voice, onProgress) => {
  const dir = import.meta.env.DEV ? '/node_modules/phonon-tts/' : new URL(`${__PHONON_DIR__}/`, import.meta.url).href;
  const { PhononTTS } = (await import(/* @vite-ignore */ `${dir}index.js`)) as typeof import('phonon-tts');
  // An explicit model, no cache and one CPU thread: the package then fetches only the URLs given here.
  const tts = await PhononTTS.load({ lang: 'en', quant: 'q8', model, voices: [voice], cache: false, threads: 1, device: 'cpu', onProgress });
  return {
    sampleRate: tts.sampleRate,
    stream: (text, options) => tts.stream(text, options),
    dispose: () => tts.dispose(),
  };
};

function defaultDeps(engineId: string): PhononDeps {
  return {
    modelBase: new URL(`${MODEL_ROUTE}${engineId}/`, location.origin).href,
    fetchText: async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error('The voice list is not downloaded');
      return res.text();
    },
    start: startPackage,
  };
}
