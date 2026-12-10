/**
 * The contract between the read aloud player and a speech engine. An engine turns one prepared
 * chunk of text into audio; the player owns everything else (queue, timing, rate, highlight).
 *
 * Plain data (`EngineInfo`) is shared with the Electron main process, which holds the download
 * allowlist, so keep this file free of DOM and Node imports.
 */

/** Where the engine's code runs. `renderer` engines work in the web build; the others need the desktop app. */
export type EngineRuntime = 'renderer' | 'main' | 'helper';

/** How the player cuts the note into requests. Some models lose prosody on single sentences; others fail on long input. */
export type ChunkPolicy =
  | { kind: 'sentence' }
  | { kind: 'paragraph' | 'chars'; maxChars: number; maxUnits?: number; shortFirst?: boolean };

export interface VoiceInfo {
  /** Stable within the engine; stored in settings. */
  id: string;
  name: string;
  /** BCP 47 tag, such as "en-US". */
  lang: string;
  /** One short phrase for the picker: "warm, measured", "British, fast". */
  description?: string;
}

/** A model file the engine needs. The download manager fetches only URLs declared here. */
export interface ModelFile {
  /** File name inside the engine's model folder. Letters, digits, dot, dash and underscore only. */
  name: string;
  /** HTTPS URL at a pinned revision. */
  url: string;
  bytes: number;
  /** Lowercase hex SHA-256 of the whole file. */
  sha256: string;
}

export interface EngineLicense {
  /** SPDX id or short name, such as "Apache-2.0". */
  id: string;
  /** One line for the settings list and the download dialog: who made it and what the terms allow. */
  summary: string;
  url?: string;
}

export interface EngineInfo {
  /** Stable, lowercase, dash-separated: "system", "kokoro". */
  id: string;
  name: string;
  /** One sentence for the settings list. */
  description: string;
  runtime: EngineRuntime;
  /**
   * `pcm` engines return samples that the shared player schedules, stretches and mixes.
   * `speaker` engines play their own audio (the system voices through Web Speech) and report progress.
   */
  output: 'pcm' | 'speaker';
  /** Voices known without loading the engine. `speaker` engines usually list theirs at run time. */
  voices: VoiceInfo[];
  /** Files to download before first use; empty when nothing is downloaded. */
  files: ModelFile[];
  license: EngineLicense;
  chunking: ChunkPolicy;
  /** The engine uses `SynthRequest.context` to shape prosody across chunk boundaries. */
  usesContext: boolean;
  /** Apply Tessera's number and abbreviation normalization before synthesis. Off for engines with a better front end of their own. */
  normalize: boolean;
  /** Output sample rate of a `pcm` engine, in hertz. */
  sampleRate?: number;
  /** Speaks only Latin script: other letters are folded to Latin where they can be, and text with none left is skipped. */
  latinOnly?: boolean;
  /** For tests only: hidden from settings and pickers. */
  hidden?: boolean;
  /** Who made the model. */
  maker?: string;
  /** Speed on the reference Mac, as one phrase for the settings list. */
  speed?: string;
  /** Seconds of audio made per second of synthesis; playback faster than this can outrun the engine. */
  realTimeFactor?: number;
  /**
   * Highest playback speed the engine kept up with on the reference Mac, measured by replaying its
   * synthesis times through the player's buffer; shown as a hint in settings.
   */
  keepsUpTo?: number;
  /** Typical integrated loudness of the engine's speech in LUFS, so the first sentence plays at the matched level. */
  loudness?: number;
  /** The license does not allow commercial use, so the engine is offered for a personal trial only. */
  trialOnly?: boolean;
  /** Runs from a voice lab folder chosen in settings (desktop app only). */
  voiceLab?: boolean;
  /**
   * A neural engine whose model files the desktop app downloads when the user asks. The file list
   * is kept in the main process, so `files` stays empty.
   */
  downloadable?: boolean;
  /** The downloadable engine that settings lists first and a user who never chose an engine gets once it is installed. */
  recommended?: boolean;
  /** What the engine costs on a measured Mac; see `isComfortable`. */
  budget?: EngineBudget;
  /** A large model that the reference Mac runs near real time; settings keep it in the experimental group. */
  heavy?: boolean;
  /** What runs the model, for the settings list: "MLX", "ONNX Runtime", "Core ML". */
  runtimeName?: string;
}

/**
 * What an engine costs, measured by "Read aloud: measure engines on this Mac" or by the lab:
 * one fixed passage read sentence by sentence, with the machine idle and beside a synthetic load.
 */
export interface EngineBudget {
  /** Seconds of audio per second of synthesis, idle. */
  realTimeFactor: number;
  /** The same beside the synthetic background load. */
  loadedRealTimeFactor: number;
  /** Peak memory of the helper in MB: the larger of its resident size and what MLX reports. */
  memoryMb: number;
  /** Median time from request to the first audio of a sentence, idle, in milliseconds. */
  firstAudioMs: number;
  /** The machine and date: "Apple M5, 2026-12-09". */
  measuredOn: string;
}

/** An engine is comfortable when it stays 4x ahead of real time under load and uses under 1 GB. */
export const COMFORTABLE_REAL_TIME = 4;
export const COMFORTABLE_MEMORY_MB = 1024;

/** True for an engine measured to run without stutter on a busy machine. Unmeasured engines are not. */
export function isComfortable(budget: EngineBudget | undefined): boolean {
  return !!budget && budget.loadedRealTimeFactor >= COMFORTABLE_REAL_TIME && budget.memoryMb < COMFORTABLE_MEMORY_MB;
}

/** Under this speed beside a load the player cannot stay ahead of normal playback, and above this memory an engine is no light one. */
export const HEAVY_REAL_TIME = 1.5;
export const HEAVY_MEMORY_MB = 2048;

/**
 * Where settings list a voice lab engine. `steady` passed `isComfortable`. `light` is a measured small
 * model that missed it: it is offered beside the steady ones with its figures and no steady claim.
 * `heavy` goes to the collapsed experimental group: the catalog's large models, any engine measured
 * near real time or above 2 GB, and a lab's engine that comes without figures.
 */
export type EngineStanding = 'steady' | 'light' | 'heavy';

/** True for an engine that runs a neural model in a helper: from a voice lab folder or from downloaded files. */
export const isNeural = (info: EngineInfo) => !!info.voiceLab || !!info.downloadable;

export function engineStanding(info: EngineInfo, budget = info.budget): EngineStanding {
  if (info.heavy || (budget && (budget.loadedRealTimeFactor < HEAVY_REAL_TIME || budget.memoryMb >= HEAVY_MEMORY_MB))) return 'heavy';
  if (listsAsSteady(info, budget)) return 'steady';
  return budget ? 'light' : 'heavy';
}

/** Why a light engine is not listed as steady, in a few words; empty for a steady or heavy one. */
export function shortfall(info: EngineInfo, budget = info.budget): string {
  if (!budget || engineStanding(info, budget) !== 'light') return '';
  const slow = budget.loadedRealTimeFactor < COMFORTABLE_REAL_TIME;
  const big = budget.memoryMb >= COMFORTABLE_MEMORY_MB;
  return [slow ? `under ${COMFORTABLE_REAL_TIME}x beside a load` : '', big ? `over ${COMFORTABLE_MEMORY_MB / 1024} GB` : ''].filter(Boolean).join(', ');
}

/** The speed that ranks light engines: measured beside a load, else half the catalog's idle speed. */
export const rankSpeed = (info: EngineInfo, budget = info.budget) => budget?.loadedRealTimeFactor ?? (info.realTimeFactor ?? 0) / 2;

/**
 * Whether settings lists the engine with the steady ones. Without a measured budget, an engine counts
 * as steady only when its idle speed on the reference Mac is twice the threshold, leaving room for load.
 */
export function listsAsSteady(info: EngineInfo, budget = info.budget): boolean {
  return budget ? isComfortable(budget) : (info.realTimeFactor ?? 0) >= 2 * COMFORTABLE_REAL_TIME;
}

/** A load that failed in a way a plain retry cannot fix. */
export class EngineLoadError extends Error {
  constructor(readonly code: 'no-lab' | 'keeps-stopping', message: string) {
    super(message);
    this.name = 'EngineLoadError';
  }
}

export interface SynthRequest {
  /** Prepared text of one chunk. */
  text: string;
  voice: string;
  /** Neighboring text for engines with `usesContext`; never spoken. */
  context?: { before?: string; after?: string };
  /** Aborted when the chunk is no longer wanted (stop, skip, edit, engine switch). */
  signal: AbortSignal;
  /** 0 for the first try; 1 when the player retries a chunk whose audio ran far too long. */
  attempt?: number;
}

/** A spoken word, by character range in `SynthRequest.text` and time in seconds from the chunk start. */
export interface WordTiming {
  from: number;
  to: number;
  start: number;
  end: number;
}

/** What a `pcm` engine yields. One `audio` event is a whole chunk; several are a stream. Samples are mono Float32 in [-1, 1]. */
export type SynthEvent =
  | { type: 'audio'; samples: Float32Array; sampleRate: number }
  | { type: 'words'; words: WordTiming[] };

export interface LoadProgress {
  /** Between 0 and 1, or null when unknown. */
  fraction: number | null;
  message?: string;
}

interface EngineBase {
  readonly info: EngineInfo;
  /**
   * Prepares the engine (loads the model, starts a helper). Called once before the first request and
   * again after `unload`. Rejects with a readable message when the engine cannot run here.
   */
  load(onProgress?: (p: LoadProgress) => void): Promise<void>;
  /** Releases memory and stops any process. The registry calls it before another engine loads. */
  unload(): Promise<void>;
  /** The voices available now; may differ from `info.voices` once loaded. */
  voices(): Promise<VoiceInfo[]>;
}

export interface PcmEngine extends EngineBase {
  readonly kind: 'pcm';
  /** Produces audio for one chunk. Must stop promptly, without throwing, when `req.signal` aborts. */
  synthesize(req: SynthRequest): AsyncIterable<SynthEvent>;
}

export interface SpeakRequest {
  text: string;
  voice: string;
  /** 0.75 to 3; the engine applies it natively. */
  rate: number;
  /** 0 to 1. */
  volume: number;
  signal: AbortSignal;
  /** Character offset in `text` of the word being spoken, when the engine reports boundaries. */
  onWord?(from: number, to: number): void;
}

export interface SpeakerEngine extends EngineBase {
  readonly kind: 'speaker';
  /** Speaks `req.text` and resolves when it finished or was aborted. Rejects on an engine error. */
  speak(req: SpeakRequest): Promise<void>;
}

export type Engine = PcmEngine | SpeakerEngine;

/** How an engine reaches the app: its plain description plus a loader for its code. */
export interface EngineEntry {
  info: EngineInfo;
  /** False when this build or browser cannot run the engine (no Web Speech, no desktop app). */
  available(): boolean;
  create(): Promise<Engine>;
}

/** A load that a later engine choice replaced before it finished. Callers drop it without a notice. */
export class SupersededError extends Error {
  override name = 'SupersededError';
  constructor() {
    super('A later engine choice replaced this load');
  }
}
