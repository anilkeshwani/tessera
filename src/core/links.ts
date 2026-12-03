import type { FileCache, Pos } from './metadata/types';

/** Splits "Note#Heading" into `{ path: "Note", subpath: "#Heading" }`. */
export function parseLinktext(_linktext: string): { path: string; subpath: string } {
  throw new Error('not implemented');
}

export interface SubpathTarget {
  type: 'heading' | 'block';
  /** Range of the heading's whole section (up to the next heading of the same or higher level) or of the block. */
  pos: Pos;
}

/** Locates "#Heading", "#H1#H2" or "#^blockid" inside a file's cache. Null when not found. */
export function resolveSubpath(_cache: FileCache, _subpath: string): SubpathTarget | null {
  throw new Error('not implemented');
}
