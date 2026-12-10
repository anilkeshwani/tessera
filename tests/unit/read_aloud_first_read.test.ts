import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import type { NativeReadAloud, NativeReadAloudEvent } from '@/platform/tesseraNative';
import { ReadAloudController } from '@/features/readAloud/controller';
import { refreshNativeEngines } from '@/features/readAloud/engines/registry';
import type { AudioOut, PlayHandle } from '@/features/readAloud/player/audioOut';

// The first read of a session creates the runtime, which asks the main process for its engines
// while the read starts. That answer arrives over IPC after the read has picked its engine.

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

function fakeNative(enginesMs: number) {
  const listeners = new Set<(rid: string, ev: NativeReadAloudEvent) => void>();
  const loads: string[] = [];
  const native: NativeReadAloud = {
    engines: () => new Promise((r) => setTimeout(() => r(['lab-phonon', 'lab-kokoro']), enginesMs)),
    files: async () => { throw new Error('unused'); },
    download: async () => {},
    cancelDownload: async () => {},
    removeFiles: async () => {},
    modelFile: async () => new ArrayBuffer(0),
    onProgress: () => () => {},
    load: async (id) => {
      loads.push(id);
      return { sampleRate: 24000, voices: [] };
    },
    unload: async () => {},
    synthesize: async (rid) => {
      setTimeout(() => {
        const samples = new Float32Array(2400).fill(0.1);
        for (const cb of listeners) cb(rid, { type: 'audio', samples, sampleRate: 24000 });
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
  return { native, loads };
}

describe('the first read after launch', () => {
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => {
    delete g.window;
  });

  it('reads with the chosen desktop engine while the engine list is still on its way', async () => {
    const { native, loads } = fakeNative(30);
    g.window = { tesseraNative: { readAloud: native } };
    const notice = vi.fn();
    const app = {
      settings: { data: <T,>() => ({ engine: 'lab-phonon' }) as T, setData: () => {} },
      vault: { read: async () => 'First sentence here. Second sentence here.', on: () => () => {} },
      ui: { notice },
    } as unknown as App;
    // As createRuntime does: the refresh starts and the read starts without waiting for it.
    void refreshNativeEngines();
    const ctl = new ReadAloudController(app, () => new ClockOut());
    void ctl.start({ kind: 'note', path: 'note.md' });
    await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 2000, interval: 5 }).catch(() => {});
    const result = { status: ctl.status(), engine: ctl.engineId(), loads, notices: notice.mock.calls.map((c) => c[0]) };
    await ctl.dispose();
    expect(result).toEqual({ status: 'playing', engine: 'lab-phonon', loads: ['lab-phonon'], notices: [] });
  });
});
