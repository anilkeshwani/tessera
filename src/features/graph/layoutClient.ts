import type { LayoutInMessage, LayoutTick } from './layoutCore';

/** Talks to the layout worker, or runs the engine on the main thread when workers are unavailable. */
export interface LayoutClient {
  send(msg: LayoutInMessage, transfer?: Transferable[]): void;
  dispose(): void;
  readonly inWorker: boolean;
}

export async function createLayoutClient(onTick: (t: LayoutTick) => void): Promise<LayoutClient> {
  try {
    const worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module', name: 'graph-layout' });
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), 1500);
      worker.onerror = (e) => {
        e.preventDefault();
        clearTimeout(timer);
        resolve(false);
      };
      worker.onmessage = (e: MessageEvent<LayoutTick>) => {
        clearTimeout(timer);
        resolve(true);
        onTick(e.data);
      };
      // An empty graph answers with one tick, which proves the worker script loaded.
      worker.postMessage({ type: 'graph', version: -1, ids: [], links: new Uint32Array(0) } satisfies LayoutInMessage);
    });
    if (ok) {
      worker.onmessage = (e: MessageEvent<LayoutTick>) => onTick(e.data);
      worker.onerror = (e) => console.error('graph layout worker failed', e.message);
      return {
        inWorker: true,
        send: (msg, transfer) => worker.postMessage(msg, transfer ?? []),
        dispose: () => {
          worker.postMessage({ type: 'dispose' } satisfies LayoutInMessage);
          worker.terminate();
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
