import type { RemoteConnectionState, RemoteVaultStatus } from '@/platform/tesseraNative';
import { remoteErrorSentence } from './errorText';

/** The values behind the status bar item and the panel of a remote vault. */
export interface StatusView {
  state: RemoteConnectionState;
  /** Short state name for the panel and the tooltip. */
  stateLabel: string;
  /** Text next to the host in the status bar; empty when nothing is waiting. */
  pendingLabel: string;
  /** One sentence for the tooltip and the accessible name. */
  summary: string;
}

const STATE_LABEL: Record<RemoteConnectionState, string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  offline: 'Offline, reconnecting',
  failed: 'Failed',
};

export function pendingLabel(n: number): string {
  return n > 0 ? `${n} ${n === 1 ? 'change' : 'changes'} waiting` : '';
}

/**
 * `status` is null before the first answer; the item then reads as connecting. `notesPending` counts the
 * renderer's offline journal; `status.pending` counts the settings writes main holds.
 */
export function statusView(host: string, status: RemoteVaultStatus | null, notesPending = 0): StatusView {
  const state = status?.state ?? 'connecting';
  const waiting = pendingLabel((status?.pending ?? 0) + notesPending);
  // The server answered, so this is no connection failure: the folder itself is not there.
  const label = status?.error?.kind === 'vault-missing' ? 'Folder missing' : STATE_LABEL[state];
  return {
    state,
    stateLabel: label,
    pendingLabel: waiting,
    summary: `${host}: ${label.toLowerCase()}${waiting ? `, ${waiting}` : ''}`,
  };
}

/** The panel's breakdown of waiting changes: both counts when either is non-zero, else nothing. */
export function pendingLines(status: RemoteVaultStatus | null, notesPending: number): string[] {
  const settings = status?.pending ?? 0;
  if (!settings && !notesPending) return [];
  return [`Notes waiting to save: ${notesPending}`, `Settings waiting to save: ${settings}`];
}

/** The sentence for the panel when the connection has an error, else null. */
export function statusErrorSentence(host: string, status: RemoteVaultStatus | null): string | null {
  if (!status?.error) return null;
  return remoteErrorSentence(status.error, host);
}

/** Says why changes made on the server can arrive late, or null when watching works. */
export function watchNote(status: RemoteVaultStatus | null): string | null {
  if (status?.watch?.state !== 'degraded') return null;
  const why = status.watch.reason ? ` (${status.watch.reason})` : '';
  return `The server cannot watch this folder for changes${why}, so changes made on the server can take up to 30 seconds to appear. Tessera checks the whole folder on a timer instead.`;
}

/** "v20.11.1", "git 2.43", "Tessera 1.2.0": versions of the server's parts, in display order. */
export function serverVersions(status: RemoteVaultStatus | null): { label: string; value: string }[] {
  const s = status?.server;
  if (!s) return [];
  return [
    { label: 'Node', value: s.node },
    { label: 'Git', value: s.git ?? 'not installed' },
    { label: 'Server', value: s.version },
  ];
}
