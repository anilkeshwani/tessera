// Electron's IPC drops `.code` and wraps the message ("Error invoking remote method '...': Error: ECONFLICT: ..."),
// so the code is read from anywhere in the message.
const CODE = /(?:^|[\s:])(E[A-Z0-9]{3,})(?=:|\s|$)/;

/** The errno-style code of a file system error (`ENOENT`, `ECONFLICT`, `EDISCONNECTED`), or null. */
export function fsErrorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) return code;
  const m = CODE.exec(err instanceof Error ? err.message : String(err));
  return m ? m[1] : null;
}

/** The connection to a remote vault was down, or a call on it timed out (it may still have landed). */
export const isOfflineCode = (code: string | null): boolean => code === 'EDISCONNECTED' || code === 'ETIMEDOUT';
