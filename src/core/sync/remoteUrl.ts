/** Validation of sync remote URLs. Pure: shared by the renderer, the Electron main process and tests. */

export interface RemoteUrlCheck {
  ok: boolean;
  /** Normalized URL without a trailing slash, when valid. */
  url?: string;
  host?: string;
  error?: string;
}

/**
 * Accepts only `https://host[:port]/path` without credentials, query or fragment. Credentials in the
 * URL would end up in git config and logs, so they are refused even though git accepts them.
 */
export function checkRemoteUrl(raw: string): RemoteUrlCheck {
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Enter the HTTPS address of the repository.' };
  if (/^[\w.-]+@[\w.-]+:/.test(text)) return { ok: false, error: 'SSH addresses are not supported. Use the HTTPS address of the repository.' };
  // URL() resolves dot segments silently, so they are checked on the raw text.
  if (/\/\.{1,2}(\/|$)/.test(text.replace(/^[a-z]+:\/\//i, '/'))) return { ok: false, error: 'The repository path must not contain "." or ".." segments.' };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, error: 'This is not a valid address.' };
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'Only https:// addresses are allowed.' };
  if (u.username || u.password) return { ok: false, error: 'Remove the user name or token from the address; enter them in the fields below.' };
  if (u.search || u.hash) return { ok: false, error: 'The address must not contain "?" or "#".' };
  if (!u.hostname || /[\s\\]/.test(text)) return { ok: false, error: 'This is not a valid address.' };
  const path = u.pathname.replace(/\/+$/, '');
  if (!path || path === '/') return { ok: false, error: 'The address must include the repository path, for example https://github.com/you/notes.git.' };
  return { ok: true, url: `https://${u.host}${path}`, host: u.host.toLowerCase() };
}

/** Lowercase `host[:port]` of an https URL, or null. */
export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * True when `url` is a smart-HTTP request for the repository at `remote`: the same https host and
 * one of the three endpoints git uses. Used to restrict the native request channels.
 */
export function isGitRequestFor(remote: string, url: string): boolean {
  const r = checkRemoteUrl(remote);
  if (!r.ok) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.host.toLowerCase() !== r.host) return false;
  const base = new URL(r.url!).pathname;
  const rest = u.pathname.startsWith(base) ? u.pathname.slice(base.length) : null;
  if (rest === null) return false;
  if (rest === '/info/refs') return u.searchParams.get('service') === 'git-upload-pack' || u.searchParams.get('service') === 'git-receive-pack';
  return (rest === '/git-upload-pack' || rest === '/git-receive-pack') && !u.search;
}
