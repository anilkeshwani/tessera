/// <reference lib="webworker" />
import { LayoutEngine, type LayoutInMessage } from './layoutCore';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const engine = new LayoutEngine((msg, transfer) => scope.postMessage(msg, transfer));
scope.onmessage = (e: MessageEvent<LayoutInMessage>) => engine.handle(e.data);
