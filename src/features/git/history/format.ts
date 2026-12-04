/** Date and hash formatting shared by the history view, the detail panel and the status item. */

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 d ago", "3 w ago", "5 mo ago", "2 y ago". Inputs are epoch seconds. */
export function relativeDate(sec: number, nowMs: number = Date.now()): string {
  const diff = Math.round(nowMs / 1000 - sec);
  if (diff < 0) return 'in the future';
  if (diff < 45) return 'just now';
  if (diff < HOUR) return `${Math.max(1, Math.round(diff / MIN))} min ago`;
  if (diff < DAY) return `${Math.round(diff / HOUR)} h ago`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} d ago`;
  if (days < 30) return `${Math.floor(days / 7)} w ago`;
  if (days < 365) return `${Math.floor(days / 30)} mo ago`;
  return `${Math.floor(days / 365)} y ago`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-03-07 14:05" in local time. */
export function absoluteDate(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

/** `stash@{n}` for a stash index. */
export function stashRef(index: number): string {
  return `stash@{${index}}`;
}
