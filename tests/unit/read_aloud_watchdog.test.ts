import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import type { NativeReadAloud, NativeReadAloudEvent } from '@/platform/tesseraNative';
import { ReadAloudController } from '@/features/readAloud/controller';
import { refreshNativeEngines } from '@/features/readAloud/engines/registry';
import type { AudioOut, PlayHandle } from '@/features/readAloud/player/audioOut';

class ClockOut implements AudioOut {
  private t0 = performance.now();
  now() {
    return (performance.now() - this.t0) / 1000;
  }
  play(): PlayHandle {
    return { stop() {} };
  }
  async suspend() {}
  async resume() {}
  setVolume() {}
  close() {}
}

/** The main process with a helper whose first load hangs until it is unloaded, as a stuck model would. */
function hangingNative() {
  const listeners = new Set<(rid: string, ev: NativeReadAloudEvent) => void>();
  const calls: string[] = [];
  let hung: ((r: { superseded: true }) => void) | null = null;
  const native: NativeReadAloud = {
    engines: async () => ['lab-phonon'],
    files: async () => { throw new Error('unused'); },
    download: async () => {},
    cancelDownload: async () => {},
    removeFiles: async () => {},
    modelFile: async () => new ArrayBuffer(0),
    onProgress: () => () => {},
    load: (id) => {
      calls.push(`load ${id}`);
      if (calls.filter((c) => c.startsWith('load')).length === 1) return new Promise((r) => { hung = r; });
      return Promise.resolve({ sampleRate: 24000, voices: [] });
    },
    unload: async (id) => {
      calls.push(`unload ${id}`);
      hung?.({ superseded: true });
      hung = null;
    },
    synthesize: async (rid) => {
      setTimeout(() => {
        for (const cb of listeners) cb(rid, { type: 'audio', samples: new Float32Array(2400).fill(0.1), sampleRate: 24000 });
        for (const cb of listeners) cb(rid, { type: 'done' });
      }, 5);
    },
    cancel: () => {},
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    setContextMenu: () => {},
  };
  return { native, calls };
}

const g = globalThis as unknown as { window?: unknown };
afterEach(() => {
  delete g.window;
});

it('gives up on an engine stuck loading with a message, and play tries again', async () => {
  const { native, calls } = hangingNative();
  g.window = { tesseraNative: { readAloud: native } };
  await refreshNativeEngines();
  const notice = vi.fn();
  const app = {
    settings: { data: <T,>() => ({ engine: 'lab-phonon' }) as T, setData: () => {} },
    vault: { read: async () => 'First sentence here. Second sentence here.', on: () => () => {} },
    ui: { notice },
  } as unknown as App;
  const ctl = new ReadAloudController(app, () => new ClockOut());
  ctl.loadingLimitMs = 60;
  void ctl.start({ kind: 'note', path: 'note.md' });
  await vi.waitFor(() => expect(ctl.status()).toBe('loading'));
  await vi.waitFor(() => expect(ctl.status()).toBe('paused'), { timeout: 1000, interval: 5 });
  expect(ctl.notice()).toMatch(/^Press play to try again\. The voice engine did not respond/);
  // The stuck helper is released, so the retry starts a fresh one.
  expect(calls).toEqual(['load lab-phonon', 'unload lab-phonon']);
  ctl.toggle();
  await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 1000, interval: 5 });
  expect(ctl.notice()).toBeNull();
  expect(calls).toEqual(['load lab-phonon', 'unload lab-phonon', 'load lab-phonon']);
  expect(notice).not.toHaveBeenCalled();
  await ctl.dispose();
});

it('turns a failed engine load into the same retry in the player', async () => {
  const { native } = hangingNative();
  let fail = true;
  native.load = async () => {
    if (fail) {
      fail = false;
      throw new Error('Timed out loading the voice model');
    }
    return { sampleRate: 24000, voices: [] };
  };
  g.window = { tesseraNative: { readAloud: native } };
  await refreshNativeEngines();
  const app = {
    settings: { data: <T,>() => ({ engine: 'lab-phonon' }) as T, setData: () => {} },
    vault: { read: async () => 'First sentence here. Second sentence here.', on: () => () => {} },
    ui: { notice: vi.fn() },
  } as unknown as App;
  const ctl = new ReadAloudController(app, () => new ClockOut());
  await ctl.start({ kind: 'note', path: 'note.md' });
  expect(ctl.status()).toBe('paused');
  expect(ctl.notice()).toMatch(/^Press play to try again\. Could not start .*Timed out loading the voice model/);
  ctl.toggle();
  await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 1000, interval: 5 });
  await ctl.dispose();
});
