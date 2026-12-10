import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { NativeDownloadable, NativeReadAloud } from '@/platform/tesseraNative';
import { refreshNativeEngines, trialDefaultEngine } from '@/features/readAloud/engines/registry';

const g = globalThis as unknown as { window?: unknown };
let downloadableState: typeof import('@/features/readAloud/ui/SettingsTab').downloadableState;
let runtimeNote: typeof import('@/features/readAloud/ui/SettingsTab').runtimeNote;

// The settings module registers Solid event delegation on import, which needs a document.
beforeAll(async () => {
  g.window = { document: { addEventListener() {} } };
  ({ downloadableState, runtimeNote } = await import('@/features/readAloud/ui/SettingsTab'));
  delete g.window;
});

const pack = (over: Partial<NativeDownloadable> = {}): NativeDownloadable => ({
  engineId: 'phonon', supported: true, runtime: true, complete: false, totalBytes: 110_000_000, presentBytes: 0, sources: [], ...over,
});

describe('runtimeNote', () => {
  const part = (over: Partial<NonNullable<NativeDownloadable['runtimeParts']>[number]> = {}) => ({
    name: 'numpy', version: '2.5.5', license: 'BSD-3-Clause', url: 'https://files.pythonhosted.org/x.whl', bytes: 10_000_000, unpackedBytes: 30_000_000, installed: false, shared: false, ...over,
  });

  it('gives the download and disk size of a runtime nothing else has fetched yet', () => {
    expect(runtimeNote([part({ shared: true }), part({ shared: true }), part()]))
      .toBe('It also needs a runtime: Python and 2 packages, 30 MB to download and 90 MB on disk in all. This is a one-time download: other engines reuse 2 of the 3 parts fetched now.');
  });

  it('says what is already installed and not fetched again', () => {
    expect(runtimeNote([part({ installed: true }), part({ shared: true })]))
      .toBe('It also needs a runtime: Python and 1 package, 10 MB to download and 60 MB on disk in all. Already installed and not fetched again: 1 of its 2 parts. This is a one-time download: other engines reuse every part fetched now.');
  });

  it('claims no reuse for parts only this engine needs', () => {
    expect(runtimeNote([part(), part()])).not.toContain('reuse');
  });

  it('says so when the whole runtime is installed', () => {
    expect(runtimeNote([part({ installed: true }), part({ installed: true })])).toBe('Its runtime (Python and 1 package, 60 MB on disk) is already installed.');
  });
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
