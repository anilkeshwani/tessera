import type { SpokenUnit } from '../text/types';

/**
 * Keeps the reading position when the note changes during playback. The rule: compare the old and
 * new text, find the one region that changed, and treat every sentence outside it as unchanged
 * (same audio, highlight shifted by the length difference). Sentences that touch the region are
 * prepared again, and audio not yet played for them is dropped.
 */

/** The changed region: `[from, toOld)` in the old text became `[from, toNew)` in the new text. */
export interface ChangeRegion {
  from: number;
  toOld: number;
  toNew: number;
}

/** The single region that differs between `a` and `b`, by common prefix and suffix. Null when equal. */
export function changeRegion(a: string, b: string): ChangeRegion | null {
  if (a === b) return null;
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, toOld: a.length - s, toNew: b.length - s };
}

/** Maps an old offset into the new text. Offsets inside the change land at its start. */
export function mapOffset(region: ChangeRegion | null, pos: number): number {
  if (!region || pos <= region.from) return pos;
  if (pos >= region.toOld) return pos + (region.toNew - region.toOld);
  return region.from;
}

function firstAtOrAfter(units: SpokenUnit[], offset: number): number {
  let lo = 0;
  let hi = units.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (units[mid].from < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface UnitMapping {
  /** New index of each old unit, or -1 when the edit touched it. */
  map: Int32Array;
  region: ChangeRegion | null;
}

export function mapUnits(oldUnits: SpokenUnit[], newUnits: SpokenUnit[], oldText: string, newText: string): UnitMapping {
  const region = changeRegion(oldText, newText);
  const map = new Int32Array(oldUnits.length).fill(-1);
  for (let i = 0; i < oldUnits.length; i++) {
    const u = oldUnits[i];
    const touched = region && u.to > region.from && u.from < region.toOld;
    if (touched) continue;
    // Untouched units lie wholly before the change or wholly after it; only the latter move.
    const from = region && u.from >= region.toOld ? u.from + region.toNew - region.toOld : u.from;
    const j = firstAtOrAfter(newUnits, from);
    const v = newUnits[j];
    if (v && v.from === from && v.speech === u.speech) map[i] = j;
  }
  return { map, region };
}

/** Where reading continues in the new units after old unit `i` finishes: the first unit that starts at or after its mapped end. */
export function nextAfter(oldUnits: SpokenUnit[], newUnits: SpokenUnit[], mapping: UnitMapping, i: number): number {
  const mapped = mapping.map[i];
  if (mapped >= 0) return mapped + 1;
  const r = mapping.region;
  const to = oldUnits[i].to;
  // The sentence being read was edited: it has been heard, so skip its new version and anything typed inside it.
  return firstAtOrAfter(newUnits, !r || to >= r.toOld ? mapOffset(r, to) : r.toNew);
}
