export type ItalicMarker = '_' | '*';

export const isItalicMarker = (s: string): s is ItalicMarker => s === '_' || s === '*';

const ENDS_IN_WORD = /[\p{L}\p{N}]$/u;
const STARTS_IN_WORD = /^[\p{L}\p{N}]/u;

/**
 * The marker to wrap with, given the text around the wrapped range. CommonMark ignores `_` beside a
 * letter or digit, so there the asterisk is used.
 */
export function italicMarkerFor(before: string, after: string, preferred: string): ItalicMarker {
  return preferred === '*' || ENDS_IN_WORD.test(before) || STARTS_IN_WORD.test(after) ? '*' : '_';
}

/** True when the runs of `marker` hugging a range include an italic one: one or three, since two is bold. */
export function italicAround(before: string, after: string, marker: ItalicMarker): boolean {
  let n = 0;
  while (before[before.length - 1 - n] === marker && after[n] === marker) n++;
  return n % 2 === 1;
}
