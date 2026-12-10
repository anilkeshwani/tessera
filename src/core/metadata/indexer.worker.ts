/// <reference lib="webworker" />
import type { PackedCache } from './packed';
import { pack } from './packWrite';
import { parseSource } from './parseSource';
import type { FileCache } from './types';

export interface ParseRequest {
  id: number;
  texts: string[];
}

/** `caches` is accepted from older or test workers; this worker answers with `packed`. */
export type ParseResponse = { id: number; packed: PackedCache[] } | { id: number; caches: FileCache[] } | { id: number; error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<ParseRequest>) => {
  const { id, texts } = ev.data;
  try {
    const packed = texts.map((t) => pack(parseSource(t)));
    // Packing here means the page receives one typed array and one string per note instead of a
    // structured clone of hundreds of small objects, and the arrays move without a copy.
    ctx.postMessage({ id, packed } satisfies ParseResponse, packed.map((p) => p.b.buffer as ArrayBuffer));
  } catch (err) {
    ctx.postMessage({ id, error: String(err) } satisfies ParseResponse);
  }
};
