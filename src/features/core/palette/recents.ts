/** Most recently used command ids, newest first. */

export const RECENT_STORED = 20;
/** Rows shown under "Recently used". */
export const RECENT_SHOWN = 5;

export function pushRecent(list: readonly string[], id: string, cap = RECENT_STORED): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, cap);
}
