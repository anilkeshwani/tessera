// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { refreshNativeEngines, trialDefaultEngine } from '@/features/readAloud/engines/registry';
import { engineStanding, shortfall, type EngineBudget, type EngineInfo } from '@/features/readAloud/engines/types';
import { VOICE_LAB_CATALOG } from '@/features/readAloud/engines/voiceLabCatalog';
import { WebAudioOut } from '@/features/readAloud/player/audioOut';
import { engineChosen, readSettings, writeSettings } from '@/features/readAloud/settings';
import { voiceMenu } from '@/features/readAloud/ui/Transport';

const budget = (realTimeFactor: number, loadedRealTimeFactor: number, memoryMb: number): EngineBudget => ({ realTimeFactor, loadedRealTimeFactor, memoryMb, firstAudioMs: 100, measuredOn: 'Apple M5 2026-12-10, busy Mac' });

/** The light lab's `measured` figures of 2026-12-10: speed on a busy Mac, the same beside 4 more busy threads, peak MB. */
const LIGHT: Record<string, EngineBudget | undefined> = {
  'light-phonon': budget(11.23, 10.65, 300),
  'light-kitten-nano': budget(14.99, 5.26, 438),
  'light-kitten-mini': budget(11.21, 3.69, 715),
  'light-pocket': budget(4.96, 5.64, 1064),
  'light-supertonic': budget(2.58, 1.8, 660),
  'light-kokoro': budget(2.03, 2.44, 856),
  'light-kokoro-coreml': undefined,
};

const lightInfo = (id: string): EngineInfo => ({
  id, name: id, description: '', runtime: 'helper', output: 'pcm', voices: [{ id: 'v', name: 'V', lang: 'en' }], files: [],
  license: { id: 'Apache-2.0', summary: '' }, chunking: { kind: 'sentence' }, usesContext: false, normalize: true, voiceLab: true, budget: LIGHT[id],
});

describe('engine standing', () => {
  it('lists every light lab engine outside the experimental group and calls only the measured fast ones steady', () => {
    const standing = Object.fromEntries(Object.keys(LIGHT).map((id) => [id, engineStanding(lightInfo(id))]));
    expect(standing).toEqual({
      'light-phonon': 'steady',
      'light-kitten-nano': 'steady',
      'light-kitten-mini': 'light',
      'light-pocket': 'light',
      'light-supertonic': 'light',
      'light-kokoro': 'light',
      // No figures yet, and its lab saw about 2.6 GB on a long passage.
      'light-kokoro-coreml': 'heavy',
    });
    expect(shortfall(lightInfo('light-kitten-mini'))).toBe('under 4x beside a load');
    expect(shortfall(lightInfo('light-pocket'))).toBe('over 1 GB');
    expect(shortfall(lightInfo('light-phonon'))).toBe('');
    expect(shortfall(lightInfo('light-kokoro-coreml'))).toBe('');
  });

  it('keeps the four large models experimental whatever is measured, and Phonon and Kokoro steady', () => {
    const standing = Object.fromEntries(VOICE_LAB_CATALOG.map((i) => [i.id, engineStanding(i, i.id === 'lab-ming' ? budget(30, 20, 200) : undefined)]));
    expect(standing).toEqual({ 'lab-ming': 'heavy', 'lab-breeze': 'heavy', 'lab-voxtral': 'heavy', 'lab-qwen3': 'heavy', 'lab-phonon': 'steady', 'lab-kokoro': 'steady' });
  });

  it('moves an engine measured near real time or above 2 GB to the experimental group', () => {
    expect(engineStanding(lightInfo('light-kokoro'), budget(2, 1.2, 800))).toBe('heavy');
    expect(engineStanding(lightInfo('light-kokoro-coreml'), budget(3, 3, 2600))).toBe('heavy');
  });
});

describe('the trial default engine', () => {
  afterEach(() => {
    delete (window as { tesseraNative?: unknown }).tesseraNative;
  });

  const offer = async (ids: string[]) => {
    const engines = async () => ids.map((id) => (id.startsWith('light-') ? lightInfo(id) : id));
    (window as { tesseraNative?: unknown }).tesseraNative = { readAloud: { engines } };
    await refreshNativeEngines();
  };

  it('is the fastest steady engine on offer, else none', async () => {
    await offer([...Object.keys(LIGHT), ...VOICE_LAB_CATALOG.map((i) => i.id)]);
    expect(trialDefaultEngine()).toBe('light-phonon');
    await offer(['light-kokoro', 'light-supertonic', 'lab-ming']);
    expect(trialDefaultEngine()).toBeUndefined();
    await offer(['lab-ming', 'lab-phonon', 'lab-kokoro']);
    expect(trialDefaultEngine()).toBe('lab-kokoro');
    // A figure measured on this Mac replaces the lab's.
    await offer(Object.keys(LIGHT));
    expect(trialDefaultEngine({ 'light-phonon': budget(3, 2, 300) })).toBe('light-kitten-nano');
  });

  it('leaves heavy engines out of the player menu unless one is in use', async () => {
    await offer(['light-phonon', 'light-kokoro', 'lab-ming', 'lab-qwen3']);
    const menu = (current: string) => voiceMenu({ ctl: { engineId: () => current, voices: () => [], voiceId: () => '' } } as never).flatMap((i) => ('label' in i && 'checked' in i ? [i.label] : []));
    expect(menu('light-phonon')).toEqual(['light-phonon', 'light-kokoro']);
    expect(menu('lab-qwen3')).toEqual(['Qwen3 TTS 1.7B CustomVoice', 'light-phonon', 'light-kokoro']);
  });

  it('does not record the default engine as a choice when another setting is saved', () => {
    let data: Record<string, unknown> = {};
    const app = { settings: { data: () => data, setData: (_k: string, v: Record<string, unknown>) => void (data = v) } } as unknown as App;
    writeSettings(app, { rate: 1.5 });
    expect(engineChosen(app)).toBe(false);
    expect(readSettings(app)).toMatchObject({ engine: 'system', rate: 1.5 });
    writeSettings(app, { engine: 'light-phonon' });
    writeSettings(app, { rate: 2 });
    expect(engineChosen(app)).toBe(true);
    expect(readSettings(app).engine).toBe('light-phonon');
  });
});

describe('audio output', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ends running after a resume that follows a pause at once', async () => {
    // Like a real context, the state changes only when the suspend or resume lands.
    class Ctx {
      state = 'running';
      currentTime = 0;
      destination = {};
      createGain() { return { connect() {}, gain: { value: 1, setValueAtTime() {} } }; }
      suspend() { return new Promise<void>((r) => setTimeout(() => { this.state = 'suspended'; r(); }, 5)); }
      resume() { return new Promise<void>((r) => setTimeout(() => { this.state = 'running'; r(); }, 5)); }
      close() { return Promise.resolve(); }
    }
    vi.stubGlobal('AudioContext', Ctx);
    const out = new WebAudioOut();
    void out.suspend();
    await out.resume();
    expect(out.state).toBe('running');
    void out.suspend();
    void out.resume();
    await out.suspend();
    expect(out.state).toBe('suspended');
  });
});
