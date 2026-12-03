/// <reference lib="webworker" />
import { createSearchHost, type SearchRequest } from './host';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const handle = createSearchHost((r) => ctx.postMessage(r));

ctx.onmessage = (ev: MessageEvent<SearchRequest>) => handle(ev.data);
