import type { GitApi } from './types';

let loading: Promise<GitApi> | null = null;

/**
 * Loads isomorphic-git on first use. The library calls the Node `Buffer` global, which browsers and
 * WebViews lack, so the `buffer` package is installed as that global first.
 */
export function loadGit(): Promise<GitApi> {
  return (loading ??= (async () => {
    const g = globalThis as { Buffer?: unknown };
    if (!g.Buffer) g.Buffer = (await import('buffer')).Buffer;
    const mod = await import('isomorphic-git');
    const api: GitApi = mod;
    return api;
  })());
}
