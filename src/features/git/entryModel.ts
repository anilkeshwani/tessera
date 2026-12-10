import type { MenuItem } from '@/ui/api';
import type { GitFileChange, GitStatus } from '@/platform/gitNative';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The status entry of a file, by repository path. */
export function fileChange(status: GitStatus | null, repoPath: string | null): GitFileChange | undefined {
  return repoPath ? status?.files.find((f) => f.path === repoPath) : undefined;
}

/** True when the file has staged, unstaged, untracked or conflicted changes. */
export const hasChanges = (status: GitStatus | null, repoPath: string | null): boolean => !!fileChange(status, repoPath);

/** Which diff shows a file's changes: the working tree one, or the staged one when only the index differs. */
export function noteDiffKind(change: GitFileChange): 'worktree' | 'staged' {
  return change.untracked || change.conflicted || change.worktree !== '.' || change.index === '.' ? 'worktree' : 'staged';
}

export function previousStatusPath(change: GitFileChange, kind: 'worktree' | 'staged'): string | undefined {
  const status = kind === 'staged' ? change.index : change.worktree;
  return status === 'R' || status === 'C' ? change.origPath : undefined;
}

/** A file can have history unless it is new to the repository. */
export function hasHistory(status: GitStatus | null, repoPath: string): boolean {
  if (!status?.head) return false;
  const c = fileChange(status, repoPath);
  return !c || (!c.untracked && c.index !== 'A');
}

/** The branch name, or the detached or empty state, as the status bar shows it. */
export function branchLabel(status: GitStatus): string {
  return status.branch ?? (status.head ? `detached ${status.head.slice(0, 7)}` : 'No commits');
}

/** The state in words, for the accessible name: "main, 3 changed files, 1 commit ahead". */
export function stateWords(status: GitStatus): string {
  const parts = [branchLabel(status)];
  parts.push(status.files.length ? plural(status.files.length, 'changed file') : 'no changes');
  if (status.upstream) {
    if (status.ahead) parts.push(`${plural(status.ahead, 'commit')} ahead`);
    if (status.behind) parts.push(`${plural(status.behind, 'commit')} behind`);
    if (!status.ahead && !status.behind) parts.push('up to date');
  } else if (status.branch) parts.push('no upstream branch');
  if (status.operation) parts.push(`${status.operation} in progress`);
  return parts.join(', ');
}

/** What a click does, then the state. */
export function statusTooltip(status: GitStatus): string {
  const lines = ['Git actions: source control, changes, pull, push, switch branch'];
  lines.push(status.describe ? `Describe: ${status.describe}` : 'No commits yet');
  if (status.upstream) lines.push(`Upstream: ${status.upstream}${status.ahead || status.behind ? ` (${status.ahead} ahead, ${status.behind} behind)` : ' (up to date)'}`);
  else if (status.branch) lines.push('No upstream branch');
  if (status.operation) lines.push(`A ${status.operation} is in progress`);
  if (status.files.length) lines.push(`${plural(status.files.length, 'changed file')}`);
  return lines.join('\n');
}

export interface NoteMenuContext {
  status: GitStatus | null;
  /** Repository paths of the selected files. */
  repoPaths: string[];
  /** Paths a history probe found empty, such as gitignored files. */
  noHistory?: ReadonlySet<string>;
  run: (id: string, repoPath: string) => void;
}

/** "Open changes" and "Show history" for one file, in the explorer's and the header's menus. */
export function noteMenu(ctx: NoteMenuContext): MenuItem[] {
  if (ctx.repoPaths.length !== 1 || !ctx.status) return [];
  const [path] = ctx.repoPaths;
  const items: MenuItem[] = [];
  if (hasChanges(ctx.status, path)) items.push({ label: 'Open changes', icon: 'git-compare', onClick: () => ctx.run('open-changes', path) });
  if (hasHistory(ctx.status, path) && !ctx.noHistory?.has(path)) items.push({ label: 'Show history', icon: 'history', onClick: () => ctx.run('show-history', path) });
  return items;
}
