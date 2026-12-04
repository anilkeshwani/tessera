/// <reference lib="webworker" />
import { warmLayoutCache } from './layoutCache';
import { LayoutEngine, type LayoutInMessage } from './layoutCore';

const scope = self as unknown as DedicatedWorkerGlobalScope;
warmLayoutCache();
const engine = new LayoutEngine((msg, transfer) => scope.postMessage(msg, transfer));
scope.onmessage = (e: MessageEvent<LayoutInMessage>) => {
  engine.handle(e.data);
  // Let a pending layout save reach IndexedDB before the view terminates the worker.
  if (e.data.type === 'dispose') void engine.flush().then(() => scope.postMessage({ type: 'disposed' }));
};
