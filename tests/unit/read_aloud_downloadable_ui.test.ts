import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { NativeDownloadable, NativeReadAloud } from '@/platform/tesseraNative';
import { refreshNativeEngines, trialDefaultEngine } from '@/features/readAloud/engines/registry';

const g = globalThis as unknown as { window?: unknown };
let downloadableState: typeof import('@/features/readAloud/ui/SettingsTab').downloadableState;

// The settings module registers Solid event delegation on import, which needs a document.
beforeAll(async () => {
  g.window = { document: { addEventListener() {} } };
  ({ downloadableState } = await import('@/features/readAloud/ui/SettingsTab'));
  delete g.window;
});

const pack = (over: Partial<NativeDownloadable> = {}): NativeDownloadable => ({
  engineId: 'phonon', supported: true, runtime: true, complete: false, totalBytes: 110_000_000, presentBytes: 0, sources: [], ...over,
});

describe('downloadableState', () => {
  it('says installed with the size', () => {
    expect(downloadableState(pack({ complete: true, presentBytes: 110_000_000 }))).toBe('Installed · 110 MB');
  });

  it('says available with the download size', () => {
    expect(downloadableState(pack())).toBe('Available · 110 MB download');
  });

  it('gives the reason when the Mac cannot run the engine', () => {
    expect(downloadableState(pack({ supported: false, runtime: false, reason: 'Not for this Mac: it needs Apple silicon.' }))).toBe('Not for this Mac: it needs Apple silicon.');
  });

  it('gives the reason when nothing can run the engine yet', () => {
    expect(downloadableState(pack({ runtime: false, reason: 'No chosen voice lab folder can run this engine.' }))).toBe('No chosen voice lab folder can run this engine.');
  });

  it('keeps the size and adds the reason for installed files with no runtime', () => {
    expect(downloadableState(pack({ complete: true, runtime: false, reason: 'No chosen voice lab folder can run this engine.' })))
      .toBe('Installed · 110 MB · No chosen voice lab folder can run this engine.');
  });
});

describe('trialDefaultEngine', () => {
  afterEach(async () => {
    g.window = {};
    await refreshNativeEngines();
    delete g.window;
  });

  async function offer(ids: string[]) {
    const native = { engines: async () => ids } as unknown as NativeReadAloud;
    g.window = { tesseraNative: { readAloud: native } };
    await refreshNativeEngines();
  }

  it('prefers the recommended engine once the main process offers it', async () => {
    await offer(['kitten-nano', 'phonon', 'light-phonon']);
    expect(trialDefaultEngine()).toBe('phonon');
  });

  it('falls back to the fastest steady engine when the recommended one is not offered', async () => {
    await offer(['kitten-nano', 'kokoro']);
    // Kitten Nano is steady (5.3x beside a load); Kokoro is not (2.4x).
    expect(trialDefaultEngine()).toBe('kitten-nano');
  });

  it('returns nothing when no neural engine is offered', async () => {
    await offer([]);
    expect(trialDefaultEngine()).toBeUndefined();
  });
});
