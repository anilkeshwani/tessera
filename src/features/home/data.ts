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

export interface OnboardingStep {
  id: 'first-note' | 'second-note' | 'link';
  label: string;
  help: string;
  done: boolean;
}

/** `onlyTitle` is the display title when the vault has exactly one note. */
export function onboardingSteps(notes: number, linked: boolean, onlyTitle?: string): OnboardingStep[] {
  return [
    { id: 'first-note', label: 'Create a note', help: 'Choose New note or press the shortcut shown on it.', done: notes >= 1 },
    {
      id: 'second-note', label: 'Create a second note',
      help: notes === 1 && onlyTitle === 'Untitled' ? 'Rename "Untitled" first so you can find it again.' : 'Two notes are enough to try linking.',
      done: notes >= 2,
    },
    { id: 'link', label: 'Link them by typing [[', help: 'In a note, type [[ and choose the other note.', done: linked },
  ];
}

export function hasResolvedLink(links: ReadonlyMap<string, ReadonlyMap<string, number>>): boolean {
  for (const targets of links.values()) if (targets.size) return true;
  return false;
}
