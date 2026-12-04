import { createSignal, type Accessor } from 'solid-js';
import type { LineHunk } from './lineDiff';

export interface NoteLineStats {
  added: number;
  removed: number;
}

export interface NoteStats {
  /** Lines added and removed in an open note against the index, or undefined when no editor reports it. Reactive. */
  get: (path: string) => NoteLineStats | undefined;
  set: (path: string, hunks: readonly LineHunk[] | null) => void;
  readonly version: Accessor<number>;
}

/**
 * Line counts the editor gutter already computes for open notes, shared with the header so it
 * needs no git process of its own. Keyed by vault path.
 */
export function createNoteStats(): NoteStats {
  const map = new Map<string, NoteLineStats>();
  const [version, setVersion] = createSignal(0);
  return {
    version,
    get(path) {
      version();
      return map.get(path);
    },
    set(path, hunks) {
      const prev = map.get(path);
      if (!hunks) {
        if (map.delete(path)) setVersion((v) => v + 1);
        return;
      }
      let added = 0;
      let removed = 0;
      for (const h of hunks) {
        added += h.newCount;
        removed += h.oldCount;
      }
      if (prev && prev.added === added && prev.removed === removed) return;
      map.set(path, { added, removed });
      setVersion((v) => v + 1);
    },
  };
}
