import { DOWNLOADABLE_CATALOG } from './downloadable';
import { TEST_ENGINE_INFO } from './testEngine';
import type { EngineInfo } from './types';
import { VOICE_LAB_CATALOG } from './voiceLabCatalog';
import { SYSTEM_ENGINE_INFO } from './webSpeech';

/** The fake helper process of the Electron tests; the main process offers it only under test. */
const TEST_HELPER_INFO: EngineInfo = {
  id: 'test-helper',
  name: 'Test helper',
  description: 'A helper process that speaks tones, for automated tests.',
  runtime: 'helper',
  output: 'pcm',
  voices: [],
  files: [],
  license: { id: 'GPL-3.0', summary: 'Part of Tessera.' },
  chunking: { kind: 'sentence' },
  usesContext: false,
  normalize: true,
  sampleRate: 16000,
  hidden: true,
};

/**
 * Every engine Tessera knows, as plain data. The Electron main process reads this list too: it
 * downloads only files declared here and starts only helpers for engines listed here. To add an
 * engine, append its `EngineInfo` and register its code in `registry.ts` (renderer engines) or
 * the `hosts` table of `electron/readAloud/ipc.ts` (main and helper engines). See docs/READ_ALOUD.md.
 */
export const ENGINE_CATALOG: EngineInfo[] = [SYSTEM_ENGINE_INFO, ...DOWNLOADABLE_CATALOG, ...VOICE_LAB_CATALOG, TEST_ENGINE_INFO, TEST_HELPER_INFO];

export function catalogEntry(id: string): EngineInfo | undefined {
  return ENGINE_CATALOG.find((e) => e.id === id);
}
