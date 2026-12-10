import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import type { NativeReadAloud, NativeReadAloudEvent } from '@/platform/tesseraNative';
import { ReadAloudController } from '@/features/readAloud/controller';
import { refreshNativeEngines } from '@/features/readAloud/engines/registry';
import type { AudioOut, PlayHandle } from '@/features/readAloud/player/audioOut';

/** An output whose clock is real time, so the session plays what the fake engine sends. */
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

/** The main process as the renderer sees it: a later load supersedes one still in progress. */
function fakeNative(loadMs: Record<string, number>) {
  let gen = 0;
  const listeners = new Set<(rid: string, ev: NativeReadAloudEvent) => void>();
  const loads: string[] = [];
  const native: NativeReadAloud = {
    engines: async () => Object.keys(loadMs),
    files: async () => { throw new Error('unused'); },
    download: async () => {},
    cancelDownload: async () => {},
    removeFiles: async () => {},
    modelFile: async () => new ArrayBuffer(0),
    onProgress: () => () => {},
    load: async (id) => {
      const mine = ++gen;
      loads.push(id);
      await new Promise((r) => setTimeout(r, loadMs[id]));
      return mine === gen ? { sampleRate: 24000, voices: [] } : { superseded: true };
    },
    unload: async () => {},
    synthesize: async (rid) => {
      setTimeout(() => {
        const samples = new Float32Array(24000).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / 24000));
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

function fakeApp(engine: string) {
  let data: Record<string, unknown> = { engine };
  const notice = vi.fn();
  const app = {
    settings: {
      data: <T,>(_key: string, fallback: T) => (data as T) ?? fallback,
      setData: (_key: string, value: Record<string, unknown>) => { data = value; },
    },
    vault: { read: async () => 'First sentence here. Second sentence here.\n\nThird sentence here.', on: () => () => {} },
    ui: { notice },
  } as unknown as App;
  return { app, notice };
}

describe('switching engines while one loads', () => {
  const g = globalThis as unknown as { window?: unknown };
  beforeEach(() => {
    g.window = {};
  });
  afterEach(() => {
    delete g.window;
  });

  async function run(sequence: string[], loadMs: Record<string, number>) {
    const { native, loads } = fakeNative(loadMs);
    (g.window as { tesseraNative: unknown }).tesseraNative = { readAloud: native };
    await refreshNativeEngines();
    const { app, notice } = fakeApp(sequence[0]);
    const ctl = new ReadAloudController(app, () => new ClockOut());
    const statuses: string[] = [];
    const engineAt: string[] = [];
    const watch = setInterval(() => {
      const s = ctl.status();
      if (statuses[statuses.length - 1] !== s) {
        statuses.push(s);
        engineAt.push(ctl.engineId());
      }
    }, 2);
    void ctl.start({ kind: 'note', path: 'note.md' });
    for (const id of sequence.slice(1)) {
      await new Promise((r) => setTimeout(r, 15));
      void ctl.setEngine(id);
    }
    await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 3000, interval: 5 });
    clearInterval(watch);
    if (statuses[statuses.length - 1] !== 'playing') {
      statuses.push('playing');
      engineAt.push(ctl.engineId());
    }
    const result = { ctl, notice, statuses, engineAt, loads };
    await ctl.dispose();
    return result;
  }

  it('shows the last engine loading then playing, with no error, across three engines', async () => {
    const r = await run(['lab-ming', 'lab-breeze', 'lab-phonon'], { 'lab-ming': 80, 'lab-breeze': 60, 'lab-phonon': 20 });
    expect(r.notice).not.toHaveBeenCalled();
    expect(r.ctl.engineId()).toBe('lab-phonon');
    expect(r.statuses).not.toContain('idle');
    expect(r.statuses[r.statuses.length - 1]).toBe('playing');
    expect(r.engineAt[r.engineAt.length - 1]).toBe('lab-phonon');
    expect(r.loads).toEqual(['lab-ming', 'lab-breeze', 'lab-phonon']);
  });

  it('switches back to the first engine while the second still loads', async () => {
    const r = await run(['lab-ming', 'lab-breeze', 'lab-ming'], { 'lab-ming': 50, 'lab-breeze': 80 });
    expect(r.notice).not.toHaveBeenCalled();
    expect(r.ctl.engineId()).toBe('lab-ming');
    expect(r.statuses).not.toContain('idle');
    expect(r.statuses[r.statuses.length - 1]).toBe('playing');
  });
});

describe('switching engines while paused', () => {
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => {
    delete g.window;
  });

  it('stays paused with the new engine', async () => {
    g.window = {};
    const { native, loads } = fakeNative({ 'lab-phonon': 1, 'lab-kokoro': 20 });
    (g.window as { tesseraNative: unknown }).tesseraNative = { readAloud: native };
    await refreshNativeEngines();
    const { app } = fakeApp('lab-phonon');
    const ctl = new ReadAloudController(app, () => new ClockOut());
    await ctl.start({ kind: 'note', path: 'note.md' });
    await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 3000, interval: 5 });
    ctl.pause();
    await vi.waitFor(() => expect(ctl.status()).toBe('paused'));
    await ctl.setEngine('lab-kokoro');
    expect(loads).toEqual(['lab-phonon', 'lab-kokoro']);
    await new Promise((r) => setTimeout(r, 60));
    expect(ctl.status()).toBe('paused');
    expect(ctl.engineId()).toBe('lab-kokoro');
    await ctl.dispose();
  });
});

describe('media session', () => {
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => {
    delete g.window;
    vi.unstubAllGlobals();
  });

  it('maps media keys to the player, reports play state and clears on stop', async () => {
    const handlers = new Map<string, (() => void) | null>();
    const ms = { metadata: null as unknown, playbackState: 'none', setActionHandler: (a: string, fn: (() => void) | null) => handlers.set(a, fn) };
    vi.stubGlobal('navigator', { mediaSession: ms });
    vi.stubGlobal('MediaMetadata', class { constructor(public init: Record<string, string>) {} });
    g.window = {};
    const { native } = fakeNative({ 'lab-phonon': 1 });
    (g.window as { tesseraNative: unknown }).tesseraNative = { readAloud: native };
    await refreshNativeEngines();
    const { app } = fakeApp('lab-phonon');
    const ctl = new ReadAloudController(app, () => new ClockOut());
    await ctl.start({ kind: 'note', path: 'note.md' });
    await vi.waitFor(() => expect(ctl.status()).toBe('playing'), { timeout: 3000, interval: 5 });
    expect([...handlers.keys()].sort()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'stop']);
    expect(ms.playbackState).toBe('playing');
    expect((ms.metadata as { init: Record<string, string> }).init).toMatchObject({ title: 'note', artist: 'Tessera' });
    handlers.get('nexttrack')!();
    expect(ctl.index()).toBe(1);
    handlers.get('pause')!();
    await vi.waitFor(() => expect(ms.playbackState).toBe('paused'));
    handlers.get('play')!();
    await vi.waitFor(() => expect(ctl.status()).not.toBe('paused'));
    handlers.get('stop')!();
    expect(ctl.status()).toBe('idle');
    expect([...handlers.values()].every((fn) => fn === null)).toBe(true);
    expect(ms.playbackState).toBe('none');
    expect(ms.metadata).toBeNull();
    await ctl.dispose();
  });
});
