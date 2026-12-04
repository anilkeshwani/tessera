import type { MenuItem } from '@/ui/api';
import type { GitStatus } from '@/platform/gitNative';
import { hasChanges, plural } from './entryModel';

export interface EntryContext {
  status: GitStatus;
  /** Repository path of the active note, or null when no file is open. */
  activePath: string | null;
  busy: boolean;
  /** Runs a command by id. */
  run: (id: string) => void;
  hotkey?: (id: string) => string | undefined;
}

/** The branch control's menu. Every action is an existing command id, so each behaves as in the palette. */
export function statusMenu(ctx: EntryContext): MenuItem[] {
  const { status, busy } = ctx;
  const changed = status.files.length;
  const hasHead = !!status.head;
  const noteChanged = hasChanges(status, ctx.activePath);
  const item = (label: string, icon: string, id: string, disabled = false): MenuItem => ({ label, icon, hotkey: ctx.hotkey?.(id), disabled, onClick: () => ctx.run(id) });
  const items: MenuItem[] = [
    item('Open source control', 'git-branch', 'git:open'),
    item(changed ? `Open all changes (${plural(changed, 'file')})` : 'Open all changes', 'git-compare', 'git:open-all-changes', changed === 0),
    item('Open changes of current note', 'git-compare', 'git:open-changes', !noteChanged),
    item('Open changes of last commit', 'git-commit-horizontal', 'git:open-last-commit', !hasHead),
    item('Show history', 'history', 'git:show-history', !hasHead),
    { type: 'separator' },
    item('Commit...', 'check', 'git:commit', busy || changed === 0),
    item(status.behind ? `Pull (${plural(status.behind, 'commit')} behind)` : status.upstream ? 'Pull' : 'Pull (no upstream branch)', 'download', 'git:pull', busy || !status.upstream),
    item(status.ahead ? `Push (${plural(status.ahead, 'commit')} ahead)` : status.upstream || !status.branch ? 'Push' : 'Publish branch', 'upload', 'git:push', busy || !hasHead),
    item('Sync', 'arrow-up-down', 'git:sync', busy || !status.branch),
    item('Switch branch...', 'git-branch', 'git:checkout'),
  ];
  if (status.operation && status.operation !== 'bisect') {
    items.push({ type: 'separator' }, item(`Continue ${status.operation}`, 'play', 'git:continue-operation'), item(`Abort ${status.operation}`, 'x', 'git:abort-operation'));
  }
  return items;
}
