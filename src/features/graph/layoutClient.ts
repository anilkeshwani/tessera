import type { LayoutInMessage, LayoutMosaic, LayoutTick } from './layoutCore';

/** Talks to the layout worker, or runs the engine on the main thread when workers are unavailable. */
export interface LayoutClient {
  send(msg: LayoutInMessage, transfer?: Transferable[]): void;
  dispose(): void;
  readonly inWorker: boolean;
}

export async function createLayoutClient(onTick: (t: LayoutTick | LayoutMosaic) => void): Promise<LayoutClient> {
  try {
    const worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module', name: 'graph-layout' });
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), 1500);
      worker.onerror = (e) => {
        e.preventDefault();
        clearTimeout(timer);
        resolve(false);
      };
      worker.onmessage = (e: MessageEvent<LayoutTick | LayoutMosaic>) => {
        clearTimeout(timer);
        resolve(true);
        onTick(e.data);
      };
      // An empty graph answers with one tick, which proves the worker script loaded.
      worker.postMessage({ type: 'graph', version: -1, ids: [], links: new Uint32Array(0) } satisfies LayoutInMessage);
    });
    if (ok) {
      let disposed = false;
      worker.onmessage = (e: MessageEvent<LayoutTick | LayoutMosaic | { type: 'disposed' }>) => {
        if (e.data.type === 'disposed') worker.terminate();
        else if (!disposed) onTick(e.data);
      };
      worker.onerror = (e) => console.error('graph layout worker failed', e.message);
      return {
        inWorker: true,
        send: (msg, transfer) => !disposed && worker.postMessage(msg, transfer ?? []),
        dispose: () => {
          if (disposed) return;
          disposed = true;
          // The worker answers "disposed" once its layout cache write is queued; a stuck worker goes anyway.
          worker.postMessage({ type: 'dispose' } satisfies LayoutInMessage);
          setTimeout(() => worker.terminate(), 1500);
        },
      };
    }
    worker.terminate();
  } catch {
    // Fall through to the main-thread engine.
  }
  const { LayoutEngine } = await import('./layoutCore');
  const engine = new LayoutEngine((msg) => onTick(msg));
  return { inWorker: false, send: (msg) => engine.handle(msg), dispose: () => engine.handle({ type: 'dispose' }) };
}
