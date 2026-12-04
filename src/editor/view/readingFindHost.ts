import type { RenderHandle } from '../render/types';
import type { ReadingFind } from './readingFind';

export interface ReadingFindTarget {
  root: () => HTMLElement;
  scroll: () => HTMLElement;
  host: () => HTMLElement;
  /** The source text that reading view last rendered. */
  text: () => string;
  reading: () => RenderHandle | null;
}

export interface ReadingFindHost {
  open(): void;
  /** Steps to the next or previous match, opening the bar first if it is closed. */
  step(dir: 1 | -1): void;
  /** Call after reading view re-renders. */
  refresh(): void;
  close(): void;
  dispose(): void;
}

const hosts = new Map<string, ReadingFindHost>();

export function readingFindFor(leafId: string): ReadingFindHost | null {
  return hosts.get(leafId) ?? null;
}

/** Find bar for a reading view; the bar's code loads on first use. */
export function createReadingFindHost(leafId: string, target: ReadingFindTarget): ReadingFindHost {
  let find: ReadingFind | null = null;
  let loading: Promise<ReadingFind | null> | null = null;
  let disposed = false;
  const load = (): Promise<ReadingFind | null> => (loading ??= import('./readingFind').then((m) => {
    if (disposed) return null;
    find = m.createReadingFind(target);
    return find;
  }));
  const host: ReadingFindHost = {
    open: () => void load().then((f) => f?.open()),
    step: (dir) => void load().then((f) => (f?.isOpen() ? f.step(dir) : f?.open())),
    refresh: () => find?.refresh(),
    close: () => find?.close(),
    dispose() {
      disposed = true;
      find?.dispose();
      find = null;
      if (hosts.get(leafId) === host) hosts.delete(leafId);
    },
  };
  hosts.set(leafId, host);
  return host;
}
