/// <reference lib="webworker" />
import { parseMarkdown } from './parse';
import type { FileCache } from './types';

export interface ParseRequest {
  id: number;
  texts: string[];
}

export type ParseResponse = { id: number; caches: FileCache[] } | { id: number; error: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<ParseRequest>) => {
  const { id, texts } = ev.data;
  try {
    const caches = texts.map(parseMarkdown);
    ctx.postMessage({ id, caches } satisfies ParseResponse);
  } catch (err) {
    ctx.postMessage({ id, error: String(err) } satisfies ParseResponse);
  }
};
