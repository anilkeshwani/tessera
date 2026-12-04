import { sourceReferences } from './references';

self.onmessage = (event: MessageEvent<{ text: string; kind: Parameters<typeof sourceReferences>[1] }>) => {
  self.postMessage(sourceReferences(event.data.text, event.data.kind));
};
