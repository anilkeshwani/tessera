/** What a status character means. Unknown characters count as open tasks. */
export type StatusType = 'todo' | 'doing' | 'done' | 'cancelled';

export interface StatusDef {
  char: string;
  name: string;
  type: StatusType;
}

/** The statuses the status menu offers, in menu order. Themes style each through `data-task`. */
export const STATUSES: StatusDef[] = [
  { char: ' ', name: 'To do', type: 'todo' },
  { char: '/', name: 'In progress', type: 'doing' },
  { char: 'x', name: 'Done', type: 'done' },
  { char: '-', name: 'Cancelled', type: 'cancelled' },
  { char: '>', name: 'Deferred', type: 'todo' },
  { char: '!', name: 'Important', type: 'todo' },
  { char: '?', name: 'Question', type: 'todo' },
];

const BY_CHAR = new Map(STATUSES.map((s) => [s.char, s]));

export function statusType(char: string): StatusType {
  if (char === 'X') return 'done';
  return BY_CHAR.get(char)?.type ?? 'todo';
}

export function statusName(char: string): string {
  if (char === 'X') return 'Done';
  return BY_CHAR.get(char)?.name ?? `Custom (${char})`;
}

/** Done and cancelled tasks are closed: they leave the open views and never block others. */
export function isClosed(char: string): boolean {
  const t = statusType(char);
  return t === 'done' || t === 'cancelled';
}

/** The status a click or the toggle command moves to: open statuses complete, closed ones reopen. */
export function toggledStatus(char: string): string {
  return isClosed(char) ? ' ' : 'x';
}
