/*
 * The helper process of NeuTTS Mini 1: the maker's engine library (libneutts, whose C interface is
 * runtime/include/neutts.h in github.com/neuphonic/neutts) behind the framed protocol of protocol.ts.
 * neuttsHost.ts starts it as `neuttsHelper.cjs <folder with libneutts.dylib, neutts-data/ and voices/>`.
 */
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { WordTiming } from '../../src/features/readAloud/engines/types';
import { encodeFrame, FrameDecoder, PROTOCOL_VERSION, type Frame } from './protocol';

// The build copies koffi's native module next to this file; its JavaScript wrapper adds nothing needed here.
const koffi = require(path.join(__dirname, 'koffi.node')) as typeof import('koffi');

const SAMPLE_RATE = 24000;
const NEURAL_ENGINE_OFF = 2;
const INVALID_ARGUMENT = 1;
/** `neutts_status`, by number. */
const STATUS = ['ok', 'invalid argument', 'not found', 'invalid model', 'invalid voice', 'unsupported language', 'out of memory', 'internal error'];

const runtime = process.argv[2];
const lib = koffi.load(path.join(runtime, 'libneutts.dylib'));
koffi.struct('neutts_options', { n_threads: 'int', data_dir: 'const char *', neural_engine: 'int', telemetry: 'int', reserved: koffi.array('int', 4) });
koffi.proto('int neutts_audio_callback(const float *samples, size_t n_samples, void *user)');
koffi.proto('void neutts_sources_callback(int n, const size_t *begins, const size_t *ends, void *user)');
koffi.proto('void neutts_word_callback(int index, const char *text, double start_s, double end_s, void *user)');
const lastError = lib.func('const char *neutts_last_error()');
const optionsDefault = lib.func('neutts_options neutts_options_default()');
const modelOpen = lib.func('int neutts_model_open(const char *backbone, const char *decoder, const neutts_options *options, _Out_ void **model)');
const voiceOpen = lib.func('int neutts_voice_open(void *model, const char *file, const char *transcript, const char *language, _Out_ void **voice)');
const synthesizeStream = lib.func('int neutts_synthesize_stream_sources(void *model, void *voice, const char *text, const char *language, uint64_t seed, neutts_audio_callback *on_audio, neutts_sources_callback *on_sources, neutts_word_callback *on_word, void *user, void **out_audio)');

/** Each built-in voice is a short encoded recording; the library needs its transcript and language too. */
const voiceList = JSON.parse(readFileSync(path.join(runtime, 'voices', 'voices.json'), 'utf8')) as Record<string, { language: string; transcript: string }>;

interface Voice { handle: unknown; language: string }
interface Synth { id: string; text: string; voice: string; attempt?: number }

let model: unknown = null;
const voices = new Map<string, Voice>();
const queue: Synth[] = [];
let active: { id: string; cancelled: boolean } | null = null;

function send(header: Frame['header'], payload?: Uint8Array): void {
  process.stdout.write(encodeFrame({ header, payload }));
}

/** A failed call's reason, read on the thread that made the call: the library keeps it per thread. */
function check(status: number): void {
  if (status) throw new Error(lastError() || STATUS[status] || 'unknown error');
}

function load(modelDir: string): void {
  const out: unknown[] = [null];
  const options = { ...optionsDefault(), data_dir: path.join(runtime, 'neutts-data'), neural_engine: NEURAL_ENGINE_OFF, telemetry: 0 };
  check(modelOpen(path.join(modelDir, 'model', 'neutts-backbone-q8_0.gguf'), path.join(modelDir, 'model', 'neutts-decoder-q8_0.gguf'), options, out));
  model = out[0];
}

function voice(id: string): Voice {
  let v = voices.get(id);
  if (!v) {
    const known = Object.hasOwn(voiceList, id) ? voiceList[id] : undefined;
    if (!known) throw new Error(`Unknown voice: ${id}`);
    const out: unknown[] = [null];
    check(voiceOpen(model, path.join(runtime, 'voices', `${id}.mtv`), known.transcript, known.language, out));
    v = { handle: out[0], language: known.language };
    voices.set(id, v);
  }
  return v;
}

/** Runs one request on a koffi worker thread; the callbacks come back to this thread between its events. */
async function synthesize(req: Synth, state: { cancelled: boolean }): Promise<void> {
  const v = voice(req.voice);
  const bytes = Buffer.from(req.text);
  const chars = (byte: number) => bytes.toString('utf8', 0, byte).length;
  let sources: { from: number; to: number }[] = [];
  let words: WordTiming[] = [];
  let seq = 0;
  const flushWords = () => {
    if (words.length) send({ t: 'words', id: req.id, words });
    words = [];
  };
  // A callback that throws would leave koffi's worker thread waiting for good: keep the error and stop the stream.
  let failure: unknown;
  const guarded = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A): number => {
    if (state.cancelled || failure) return 0;
    try {
      fn(...args);
      return 1;
    } catch (err) {
      failure = err;
      return 0;
    }
  };
  const onAudio = guarded((samples: unknown, n: number | bigint) => {
    flushWords();
    // Decoding copies the samples, which the library reuses after the callback.
    const block = koffi.decode(samples, koffi.array('float', Number(n))) as Float32Array;
    send({ t: 'audio', id: req.id, seq: seq++, sampleRate: SAMPLE_RATE }, new Uint8Array(block.buffer, block.byteOffset, block.byteLength));
  });
  const onSources = guarded((n: number, begins: unknown, ends: unknown) => {
    const offsets = (bytes: unknown) => Array.from(koffi.decode(bytes, koffi.array('size_t', n)) as ArrayLike<bigint>, (b) => chars(Number(b)));
    const to = offsets(ends);
    sources = offsets(begins).map((from, i) => ({ from, to: to[i] }));
  });
  const onWord = guarded((index: number, _text: string, start: number, end: number) => {
    if (sources[index]) words.push({ ...sources[index], start, end });
  });
  const status = await new Promise<number>((resolve, reject) => {
    // Seed 0 is the library's fixed draw; a retry of a runaway chunk takes another.
    synthesizeStream.async(model, v.handle, req.text, v.language, req.attempt ?? 0, onAudio, onSources, onWord, null, null, (err: Error | null, result: number) => (err ? reject(err) : resolve(result)));
  });
  if (state.cancelled) return;
  if (failure) throw failure;
  // The library refuses text it cannot speak within 30 s; one such sentence is passed over, not the whole reading.
  if (status === INVALID_ARGUMENT) send({ t: 'log', message: 'NeuTTS refused a chunk of text; it is skipped' });
  else if (status) throw new Error(`NeuTTS failed: ${STATUS[status] ?? status}`);
  flushWords();
  send({ t: 'done', id: req.id });
}

/** The library takes one call per model at a time. */
async function drain(): Promise<void> {
  if (active) return;
  for (let req = queue.shift(); req; req = queue.shift()) {
    const state = { id: req.id, cancelled: false };
    active = state;
    try {
      await synthesize(req, state);
    } catch (err) {
      if (!state.cancelled) send({ t: 'error', id: req.id, message: (err as Error).message });
    }
    active = null;
  }
}

function handle(header: Frame['header']): void {
  switch (header.t) {
    case 'load':
      try {
        load(String(header.modelDir));
        send({ t: 'loaded' });
      } catch (err) {
        send({ t: 'error', message: (err as Error).message });
      }
      break;
    case 'synth':
      queue.push(header as unknown as Synth);
      void drain();
      break;
    case 'cancel': {
      const waiting = queue.findIndex((r) => r.id === header.id);
      if (waiting >= 0) queue.splice(waiting, 1);
      if (active && active.id === header.id) active.cancelled = true;
      send({ t: 'cancelled', id: header.id });
      break;
    }
    case 'shutdown':
      quit();
  }
}

/**
 * Ends the process at once. `process.exit` would wait for koffi's worker thread, which mid-request
 * waits for a callback this thread no longer runs. The temporary folder goes first, since the app
 * that would remove it may already be gone.
 */
function quit(): never {
  const tmp = path.dirname(runtime);
  if (path.basename(tmp).startsWith('tessera-neutts-')) rmSync(tmp, { recursive: true, force: true });
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
}

const decoder = new FrameDecoder();
process.stdin.on('data', (chunk: Buffer) => {
  for (const frame of decoder.push(chunk)) handle(frame.header);
});
process.stdin.on('end', quit);
send({ t: 'ready', protocol: PROTOCOL_VERSION, engine: 'neutts-mini', sampleRate: SAMPLE_RATE, voices: [] });
