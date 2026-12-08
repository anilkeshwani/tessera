export const REMOTE_ERROR_KINDS = ['auth', 'host-key', 'dns', 'timeout', 'refused', 'ssh-missing', 'node-missing', 'node-too-old', 'install', 'protocol', 'vault', 'vault-missing', 'unknown'] as const;
export type RemoteErrorKind = (typeof REMOTE_ERROR_KINDS)[number];

/** What the dialog and the status panel show for a failed connection. */
export interface RemoteErrorInfo {
  kind: RemoteErrorKind;
  message: string;
  stderr: string[];
}

const KNOWN = new Set<string>(REMOTE_ERROR_KINDS);
const isKind = (k: unknown): k is RemoteErrorKind => typeof k === 'string' && KNOWN.has(k);

const lines = (s: unknown): string[] => (Array.isArray(s) ? s.map(String) : typeof s === 'string' ? s.split(/\r?\n/) : []).map((l) => l.trimEnd()).filter(Boolean);

/**
 * Reads a rejection from `remote.browse` or `remote.add`. The main process puts JSON in the message, and
 * Electron's IPC wraps it in "Error invoking remote method ...", so the JSON object is cut out of the text.
 * Anything that is not that JSON becomes `unknown` with the original message.
 */
export function parseRemoteError(err: unknown): RemoteErrorInfo {
  const text = err instanceof Error ? err.message : String(err);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const o = JSON.parse(text.slice(start, end + 1)) as { kind?: unknown; message?: unknown; stderr?: unknown };
      return { kind: isKind(o.kind) ? o.kind : 'unknown', message: typeof o.message === 'string' ? o.message : text, stderr: lines(o.stderr) };
    } catch {
      // Not the dialog's JSON; fall through to the plain message.
    }
  }
  return { kind: 'unknown', message: text, stderr: [] };
}

/**
 * One plain sentence that tells the user what to do. `host` fills in the command to try; `message` is the
 * main process's own text, shown for the kinds where it carries detail the sentence cannot.
 */
export function remoteErrorSentence(info: { kind: string; message: string }, host = 'the host'): string {
  switch (info.kind) {
    case 'auth':
      return `Tessera uses your SSH keys or agent and never asks for a password, so check that "ssh ${host}" works in a terminal without a prompt.`;
    case 'host-key':
      return `Connect once in a terminal with "ssh ${host}" and accept the host key, then try again.`;
    case 'dns':
      return `The host name "${host}" could not be found, so check the spelling and your network connection.`;
    case 'timeout':
      return 'The server did not answer in time, so check that it is reachable and try again.';
    case 'refused':
      return 'The server refused the connection, so check that SSH is running on it and that the host and port are right.';
    case 'ssh-missing':
      return 'The ssh program was not found on this computer, so install an OpenSSH client and try again.';
    case 'node-missing':
      return 'Node 20 or later is needed on the server and none was found, so install it there or set its path under Advanced.';
    case 'node-too-old':
      return 'The Node on the server is older than version 20, so install Node 20 or later there or set the path of a newer one under Advanced.';
    case 'install':
      return 'Tessera could not install its helper on the server, so check that you can write to your home folder there and try again.';
    case 'protocol':
      // Too much login-script output also fails as `protocol`; its message quotes that output.
      if (/^The server printed too much before starting/.test(info.message)) return info.message.replace(/\s+/g, ' ');
      return 'The server runs a version of Tessera that this app cannot talk to, so update Tessera and reconnect.';
    case 'vault-missing':
      return `The vault folder is not on ${host}: it was deleted or moved, or it is on a disk that is not mounted. You are working on the copy on this computer, and your changes are saved to the server when the folder is back.`;
    case 'vault':
      return 'That folder cannot be opened as a vault, so choose a folder you can read and write on the server.';
    default:
      return info.message ? `Could not connect: ${info.message.replace(/[.\s]+$/, '')}.` : 'Could not connect. Open the details for the full output.';
  }
}
