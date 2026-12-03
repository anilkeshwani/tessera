import { merge3 } from './diff3';
import { isBinary, isMergeableText } from './paths';

/** Content of one side of a file merge; null means the file does not exist on that side. */
export type Side = Uint8Array | null;

export type FileMerge =
  /** Write this content (null: delete). */
  | { kind: 'take'; data: Side; how: 'ours' | 'theirs' | 'merged' }
  /** Keep this device's content in place and write the other version to a conflict copy. */
  | { kind: 'conflict'; keep: Uint8Array; copy: Uint8Array; reason: 'overlap' | 'binary' | 'add-add' };

const dec = new TextDecoder();
const enc = new TextEncoder();

export function sameBytes(a: Side, b: Side): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Decides one file of a three-way merge. Never drops text: a delete loses to an edit, overlapping
 * text edits and binary edits keep both versions.
 */
export function mergeFile(path: string, base: Side, ours: Side, theirs: Side): FileMerge {
  if (sameBytes(ours, theirs)) return { kind: 'take', data: ours, how: 'ours' };
  if (sameBytes(base, ours)) return { kind: 'take', data: theirs, how: 'theirs' };
  if (sameBytes(base, theirs)) return { kind: 'take', data: ours, how: 'ours' };
  // Both sides changed. A deletion on one side yields to the edit on the other.
  if (!ours) return { kind: 'take', data: theirs, how: 'theirs' };
  if (!theirs) return { kind: 'take', data: ours, how: 'ours' };
  const textual = isMergeableText(path) && !isBinary(ours) && !isBinary(theirs) && (!base || !isBinary(base));
  if (!textual) return { kind: 'conflict', keep: ours, copy: theirs, reason: 'binary' };
  const r = merge3(base ? dec.decode(base) : '', dec.decode(ours), dec.decode(theirs));
  if (r.clean) return { kind: 'take', data: enc.encode(r.text), how: 'merged' };
  return { kind: 'conflict', keep: ours, copy: theirs, reason: base ? 'overlap' : 'add-add' };
}
