import type { CodeBlockProcessor, PostProcessor } from './types';

// Module-level by design: this is the extension point features and plugins register into.
const codeBlockProcessors = new Map<string, CodeBlockProcessor>();
const postProcessors = new Set<PostProcessor>();

/** Renders fenced blocks of `lang` (case-insensitive) with `fn`. Wins over built-ins such as mermaid and query. */
export function registerCodeBlockProcessor(lang: string, fn: CodeBlockProcessor): () => void {
  const key = lang.toLowerCase();
  codeBlockProcessors.set(key, fn);
  return () => {
    if (codeBlockProcessors.get(key) === fn) codeBlockProcessors.delete(key);
  };
}

export function getCodeBlockProcessor(lang: string): CodeBlockProcessor | undefined {
  return codeBlockProcessors.get(lang.toLowerCase());
}

export function hasCodeBlockProcessor(lang: string): boolean {
  return codeBlockProcessors.has(lang.toLowerCase());
}

/** Runs `fn` on every rendered section after built-in hydration. */
export function registerPostProcessor(fn: PostProcessor): () => void {
  postProcessors.add(fn);
  return () => postProcessors.delete(fn);
}

export function getPostProcessors(): PostProcessor[] {
  return [...postProcessors];
}
