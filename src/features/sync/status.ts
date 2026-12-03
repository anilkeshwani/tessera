import type { SyncStatus } from './controller';

const PHASES: Record<string, string> = {
  preparing: 'Preparing',
  committing: 'Recording changes',
  fetching: 'Receiving',
  merging: 'Merging',
  applying: 'Updating files',
  pushing: 'Sending',
};

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

/** One line for the status bar and the settings tab. */
export function describeStatus(s: SyncStatus, now = Date.now()): string {
  if (s.state === 'off') return 'Sync is not set up';
  if (s.state === 'syncing') {
    const p = s.progress;
    const phase = PHASES[p?.phase ?? 'preparing'] ?? 'Syncing';
    return p?.total ? `${phase} ${Math.min(100, Math.round(((p.loaded ?? 0) / p.total) * 100))}%` : `${phase}...`;
  }
  if (s.state === 'error') return `Sync failed: ${s.error ?? 'unknown error'}`;
  const parts = [s.lastSync ? `Synced ${ago(s.lastSync, now)}` : 'Not synced yet'];
  if (s.ahead) parts.push(`${s.ahead} to send`);
  if (s.behind) parts.push(`${s.behind} to receive`);
  if (s.pendingEdits) parts.push(`${s.pendingEdits} local change${s.pendingEdits === 1 ? '' : 's'}`);
  return parts.join(', ');
}
