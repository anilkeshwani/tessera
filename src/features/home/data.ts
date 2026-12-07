export const HOME_ROWS = 9;
export const EDITED_CANDIDATES = HOME_ROWS * 2;

export interface EditedNote {
  path: string;
  mtime: number;
}

export function selectRecent(paths: readonly string[], isNote: (path: string) => boolean): string[] {
  const recent = new Set<string>();
  for (const path of paths) {
    if (isNote(path)) recent.add(path);
    if (recent.size === HOME_ROWS) break;
  }
  return [...recent];
}

/** Keep enough candidates to fill Edited even if every Recent row is among the newest edits. */
export function insertEdited(top: EditedNote[], path: string, mtime: number): void {
  const before = (note: EditedNote) => mtime > note.mtime || (mtime === note.mtime && path < note.path);
  const end = top.length;
  if (end === EDITED_CANDIDATES && !before(top[end - 1])) return;
  let at = end;
  while (at > 0 && before(top[at - 1])) at--;
  top.splice(at, 0, { path, mtime });
  if (end === EDITED_CANDIDATES) top.pop();
}

export function selectEdited(top: readonly EditedNote[], recent: readonly string[]): EditedNote[] {
  const seen = new Set(recent);
  return top.filter(({ path }) => !seen.has(path)).slice(0, HOME_ROWS);
}

export function showGettingStarted(notes: number | undefined, dismissed: boolean): boolean {
  return notes !== undefined && notes <= 5 && !dismissed;
}
