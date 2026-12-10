import type { NativeReadAloud, NativeReadAloudEvent } from '@/platform/tesseraNative';
import { EngineLoadError, SupersededError, type EngineInfo, type PcmEngine, type SynthEvent, type SynthRequest, type VoiceInfo } from './types';

let seq = 0;

/**
 * A `pcm` engine whose code runs in the Electron main process or a helper process. The renderer
 * sends text and receives samples over IPC; everything else is the same as a renderer engine.
 */
export function createNativeEngine(info: EngineInfo, native: NativeReadAloud): PcmEngine {
  let voices: VoiceInfo[] = info.voices;
  let voice: string | undefined;
  return {
    kind: 'pcm',
    info,
    async load() {
      const r = await native.load(info.id, voice);
      if (r.superseded) throw new SupersededError();
      if (r.failed) throw new EngineLoadError(r.failed, r.message);
      if (r.voices.length) voices = r.voices;
    },
    async unload() {
      await native.unload(info.id);
    },
    async voices() {
      return voices;
    },
    async *synthesize(req: SynthRequest): AsyncIterable<SynthEvent> {
      const id = `ra-${Date.now().toString(36)}-${++seq}`;
      const queue: NativeReadAloudEvent[] = [];
      let wake: (() => void) | null = null;
      const off = native.onEvent((rid, ev) => {
        if (rid !== id) return;
        queue.push(ev);
        wake?.();
      });
      const onAbort = () => {
        native.cancel(id);
        wake?.();
      };
      req.signal.addEventListener('abort', onAbort);
      try {
        voice = req.voice;
        await native.synthesize(id, info.id, req.text, req.voice, req.context, req.attempt);
        while (!req.signal.aborted) {
          const ev = queue.shift();
          if (!ev) {
            await new Promise<void>((r) => (wake = r));
            wake = null;
            continue;
          }
          if (ev.type === 'done') return;
          if (ev.type === 'error') throw new Error(ev.message);
          yield ev;
        }
      } finally {
        off();
        req.signal.removeEventListener('abort', onAbort);
      }
    },
  };
}
