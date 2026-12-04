import type { GitFileChange, GitStatus, GitStatusCode } from '@/platform/gitNative';

export type GroupId = 'merge' | 'staged' | 'changes';

export interface Groups {
  merge: GitFileChange[];
  staged: GitFileChange[];
  changes: GitFileChange[];
}

/** Splits status into the pane's groups. A partly staged file appears in both Staged and Changes. */
export function groupChanges(files: readonly GitFileChange[]): Groups {
  const out: Groups = { merge: [], staged: [], changes: [] };
  for (const f of files) {
    if (f.conflicted) out.merge.push(f);
    else {
      if (!f.untracked && f.index !== '.') out.staged.push(f);
      if (f.untracked || f.worktree !== '.') out.changes.push(f);
    }
  }
  const byPath = (a: GitFileChange, b: GitFileChange) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  out.merge.sort(byPath);
  out.staged.sort(byPath);
  out.changes.sort(byPath);
  return out;
}

/** The badge letter of a file in a group: M, A, D, R, C (conflict), U (untracked) or T. */
export function badgeOf(f: GitFileChange, group: GroupId): string {
  if (group === 'merge') return 'C';
  if (group === 'changes' && f.untracked) return 'U';
  const code: GitStatusCode = group === 'staged' ? f.index : f.worktree;
  return code === '.' ? 'M' : code;
}

export type PrimaryKind = 'commit' | 'commit-all' | 'publish' | 'sync' | 'none';

export interface PrimaryAction {
  kind: PrimaryKind;
  label: string;
  enabled: boolean;
}

/** The commit box's primary button, following VS Code: commit, smart commit, publish or sync. */
export function primaryAction(status: GitStatus | null, busy: boolean): PrimaryAction {
  if (!status) return { kind: 'none', label: 'Commit', enabled: false };
  const g = groupChanges(status.files);
  if (g.staged.length > 0 || (status.operation && g.merge.length === 0 && g.changes.length === 0 && status.operation !== 'bisect')) {
    return { kind: 'commit', label: 'Commit', enabled: !busy && g.merge.length === 0 };
  }
  if (g.changes.length > 0) return { kind: 'commit-all', label: 'Commit all', enabled: !busy && g.merge.length === 0 };
  if (status.branch && !status.upstream && status.head) return { kind: 'publish', label: 'Publish branch', enabled: !busy };
  if (status.upstream && (status.ahead > 0 || status.behind > 0)) {
    const parts = [status.behind > 0 ? `${status.behind}↓` : '', status.ahead > 0 ? `${status.ahead}↑` : ''].filter(Boolean);
    return { kind: 'sync', label: `Sync changes ${parts.join(' ')}`, enabled: !busy };
  }
  return { kind: 'commit', label: 'Commit', enabled: false };
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The zone abbreviation `date` prints: en-GB names European zones (CET, BST), en-US the American ones (PST). */
export function zoneAbbreviation(d: Date, timeZone?: string): string {
  const name = (locale: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { timeZoneName: 'short', timeZone }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';
    } catch {
      return '';
    }
  };
  const us = name('en-US');
  if (us && !/^(GMT|UTC)[+-]/.test(us)) return us === 'UTC' ? 'UTC' : us;
  const gb = name('en-GB');
  if (gb && !/^(GMT|UTC)[+-]/.test(gb)) return gb;
  return us || gb || 'UTC';
}

/** `date` in the C locale: "Thu Dec  4 07:52:13 CET 2026" (the day is padded to two characters). */
export function dateLikeShell(d: Date, zone = zoneAbbreviation(d)): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${zone} ${d.getFullYear()}`;
}

/** One `git status --porcelain` (v1) line for a file. */
export function porcelainLine(f: GitFileChange): string {
  if (f.untracked) return `?? ${f.path}`;
  const x = f.conflicted ? 'U' : f.index === '.' ? ' ' : f.index;
  const y = f.conflicted ? 'U' : f.worktree === '.' ? ' ' : f.worktree;
  return f.origPath ? `${x}${y} ${f.origPath} -> ${f.path}` : `${x}${y} ${f.path}`;
}

/** The `jc` alias message: the date as subject and the sorted porcelain status as body. */
export function datedMessage(files: readonly GitFileChange[], now = new Date()): string {
  const lines = files.map(porcelainLine).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return lines.length ? `${dateLikeShell(now)}\n\n${lines.join('\n')}` : dateLikeShell(now);
}
