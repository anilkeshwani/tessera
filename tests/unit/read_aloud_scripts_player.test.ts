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

const g = globalThis as unknown as { window?: unknown };
afterEach(() => {
  delete g.window;
});

it('skips text in other scripts for a Latin-only lab engine and says so once', { timeout: 15_000 }, async () => {
  const listeners = new Set<(rid: string, ev: NativeReadAloudEvent) => void>();
  const texts: string[] = [];
  const native = {
    engines: async () => ['lab-kokoro'],
    load: async () => ({ sampleRate: 24000, voices: [] }),
    unload: async () => {},
    synthesize: async (rid: string, _id: string, text: string) => {
      texts.push(text);
      setTimeout(() => {
        for (const cb of listeners) cb(rid, { type: 'audio', samples: new Float32Array(240).fill(0.1), sampleRate: 24000 });
        for (const cb of listeners) cb(rid, { type: 'done' });
      }, 1);
    },
    cancel: () => {},
    onEvent: (cb: (rid: string, ev: NativeReadAloudEvent) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    setContextMenu: () => {},
  } as unknown as NativeReadAloud;
  g.window = { tesseraNative: { readAloud: native } };
  await refreshNativeEngines();
  const notice = vi.fn();
  const app = {
    settings: { data: <T,>() => ({ engine: 'lab-kokoro' }) as T, setData: () => {} },
    vault: { read: async () => 'The report opens here.\n\nОтчёт за 2024 год.\n\n第3章。\n\nThe report ends here.', on: () => () => {} },
    ui: { notice },
  } as unknown as App;
  const ctl = new ReadAloudController(app, () => new ClockOut());
  ctl.chunkPolicy = () => ({ kind: 'sentence' });
  await ctl.start({ kind: 'note', path: 'note.md' });
  await vi.waitFor(() => expect(ctl.status()).toBe('idle'), { timeout: 10_000, interval: 5 });
  expect(texts.join(' ')).toContain('The report opens here.');
  expect(texts.join(' ')).toContain('The report ends here.');
  expect(texts.every((t) => /[A-Za-z]/.test(t))).toBe(true);
  expect(notice.mock.calls).toEqual([[expect.stringMatching(/Kokoro.*reads only Latin script/)]]);
});
