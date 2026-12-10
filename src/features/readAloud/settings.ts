import type { App } from '@/core/app';
import type { ChunkMode } from './text/chunkModes';
import { DEFAULT_PREP, type PrepOptions } from './text/types';

/** Stored under `settings.data['read-aloud']` in the vault's `.tessera/settings.json`. */
export interface ReadAloudSettings {
  engine: string;
  /** Chosen voice per engine id. */
  voices: Record<string, string>;
  rate: number;
  volume: number;
  highlight: boolean;
  followScroll: boolean;
  /** Per-engine override of Tessera's normalization; missing means the engine's own default. */
  normalize: Record<string, boolean>;
  /** Shows the rating control in the player while comparing engines. */
  trial: boolean;
  /** Developer override of each engine's chunk size during the trial; missing means the engine's default. */
  chunking: Record<string, ChunkMode>;
  /** Developer option: transcribe each voice lab chunk with the lab's Whisper and synthesize suspect ones again. */
  recognitionCheck: boolean;
  /** The player shrinks to its status bar item. */
  compact: boolean;
  prep: PrepOptions;
}

export const DEFAULT_SETTINGS: ReadAloudSettings = {
  engine: 'system',
  voices: {},
  rate: 1,
  volume: 1,
  highlight: true,
  followScroll: true,
  normalize: {},
  trial: false,
  chunking: {},
  recognitionCheck: false,
  compact: false,
  prep: DEFAULT_PREP,
};

export const RATE_MIN = 0.75;
export const RATE_MAX = 3;
export const RATE_STEPS = [0.75, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2, 2.25, 2.5, 3];

export const clampRate = (r: number) => Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, r)) * 100) / 100;

const KEY = 'read-aloud';

export function readSettings(app: App): ReadAloudSettings {
  const raw = app.settings.data<Partial<ReadAloudSettings>>(KEY, {});
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    voices: { ...(raw.voices ?? {}) },
    normalize: { ...(raw.normalize ?? {}) },
    chunking: { ...(raw.chunking ?? {}) },
    prep: { ...DEFAULT_PREP, ...(raw.prep ?? {}) },
    rate: clampRate(typeof raw.rate === 'number' ? raw.rate : 1),
  };
}

/** True once the user picked an engine; until then the trial may pick its fastest light engine. */
export function engineChosen(app: App): boolean {
  return typeof app.settings.data<Partial<ReadAloudSettings>>(KEY, {}).engine === 'string';
}

export function writeSettings(app: App, patch: Partial<ReadAloudSettings>): ReadAloudSettings {
  const next = { ...readSettings(app), ...patch };
  const stored: Partial<ReadAloudSettings> = { ...next };
  // Saving another setting must not record the default engine as a choice.
  if (patch.engine === undefined && !engineChosen(app)) delete stored.engine;
  app.settings.setData(KEY, stored);
  return next;
}
