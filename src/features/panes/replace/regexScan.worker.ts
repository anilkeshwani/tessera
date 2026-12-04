import { scanText, type Guards, type Needle } from '@/core/replace/pattern';

/** Scans notes for a regular expression off the main thread; the client terminates it when one note takes too long. */
interface Request {
  id: number;
  texts: string[];
  needle: Needle;
  guards: Guards;
}

self.onmessage = (e: MessageEvent<Request>) => {
  const { id, texts, needle, guards } = e.data;
  for (const text of texts) self.postMessage({ id, scan: scanText(text, needle, guards) });
};
self.postMessage({ ready: true });
