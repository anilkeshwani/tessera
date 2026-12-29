import { net, safeStorage, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { basicAuth, filterRequestHeaders } from '../src/core/sync/http';
import { checkRemoteUrl, isGitRequestFor } from '../src/core/sync/remoteUrl';
import type { NativeSyncRequest, NativeSyncResponse } from '../src/platform/tesseraNative';

/**
 * Sync credentials and the git HTTP channel. The token stays in the main process: the renderer
 * stores it once, encrypted with safeStorage (Keychain on macOS), and from then on asks for
 * requests that this module authenticates. Requests go only to the smart-HTTP endpoints of the
 * repository the credential was saved for.
 */

interface StoredCredential {
  remoteUrl: string;
  username: string;
  /** base64 of the safeStorage ciphertext, or of the plain token when `encrypted` is false. */
  token: string;
  encrypted: boolean;
}

type Handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => void;

const MAX_REQUEST_BYTES = 512 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const ID_RE = /^[a-zA-Z0-9-]{8,64}$/;

function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new TypeError(`${what} must be a string`);
  return v;
}

class CredentialFile {
  constructor(private file: string) {}

  read(): Record<string, StoredCredential> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, StoredCredential>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  write(all: Record<string, StoredCredential>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

/**
 * On Linux without a keyring, safeStorage falls back to a key built into Chromium, which protects
 * nothing. Chromium marks that output "v10" and keyring output "v11"; the backend it names is only a
 * guess from the desktop's name.
 */
function keyringSealed(sealed: Buffer): boolean {
  return process.platform !== 'linux' || sealed.subarray(0, 3).toString('latin1') !== 'v10';
}

async function seal(text: string): Promise<Buffer | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
  const sealed = await safeStorage.encryptStringAsync(text);
  return keyringSealed(sealed) ? sealed : null;
}

async function encrypt(token: string, allowPlaintext: boolean): Promise<{ token: string; encrypted: boolean }> {
  const sealed = await seal(token);
  if (sealed) return { token: sealed.toString('base64'), encrypted: true };
  if (!allowPlaintext) throw new Error('ENCRYPTION_UNAVAILABLE: this system offers no secure storage; confirm storing the token unencrypted');
  return { token: Buffer.from(token, 'utf8').toString('base64'), encrypted: false };
}

async function decrypt(c: StoredCredential): Promise<string> {
  const raw = Buffer.from(c.token, 'base64');
  if (!c.encrypted) return raw.toString('utf8');
  return (await safeStorage.decryptStringAsync(raw)).result;
}

function validateRequest(v: unknown): NativeSyncRequest {
  const r = v as NativeSyncRequest;
  if (!r || typeof r !== 'object') throw new TypeError('request must be an object');
  const method = str(r.method ?? 'GET', 'method').toUpperCase();
  if (method !== 'GET' && method !== 'POST') throw new Error('EACCES: method not allowed');
  if (r.body !== undefined && !(r.body instanceof Uint8Array)) throw new TypeError('body must be a Uint8Array');
  if (r.body && r.body.length > MAX_REQUEST_BYTES) throw new Error('EFBIG: request body too large');
  const headers: Record<string, string> = {};
  for (const [k, val] of Object.entries(r.headers ?? {})) headers[str(k, 'header name')] = str(val, 'header value');
  return { url: str(r.url, 'url'), method, headers, body: r.body };
}

/**
 * Registers the `sync:*` IPC channels. `handle` is main.ts's trusted-sender wrapper. Ids for which
 * `isRemoteVault` is true are refused: a remote vault syncs through Git on its server.
 */
export function registerSyncIpc(handle: Handle, userDataDir: string, isRemoteVault: (id: string) => boolean = () => false): void {
  const store = new CredentialFile(path.join(userDataDir, 'sync-credentials.json'));
  const checked = (id: unknown): string => {
    if (isRemoteVault(str(id, 'id'))) throw new Error('ENOTSUP: sync is not available for a remote vault; use Git on the server');
    return id as string;
  };
  const get = (id: unknown): StoredCredential => {
    const c = store.read()[checked(id)];
    if (!c) throw new Error('ENOENT: no saved credentials for this vault; set up sync again');
    return c;
  };

  handle('sync:set-credentials', async (_e, id: string, remoteUrl: string, username: string, token: string, allowPlaintext: boolean) => {
    if (!ID_RE.test(checked(id))) throw new Error('EINVAL: bad credential id');
    const check = checkRemoteUrl(str(remoteUrl, 'remoteUrl'));
    if (!check.ok) throw new Error(`EINVAL: ${check.error}`);
    if (!str(token, 'token') || token.length > 4096 || /[\s]/.test(token)) throw new Error('EINVAL: the token is empty or malformed');
    const sealed = await encrypt(token, allowPlaintext === true);
    const all = store.read();
    all[id] = { remoteUrl: check.url!, username: str(username, 'username').slice(0, 256), ...sealed };
    store.write(all);
    return { encrypted: sealed.encrypted };
  });

  // macOS always has the Keychain, and asking it here could prompt for access just to show a dialog.
  handle('sync:secure-storage', async () => process.platform !== 'linux' || (await seal('probe')) !== null);

  handle('sync:credentials-info', (_e, id: string) => {
    const c = store.read()[checked(id)];
    return c ? { remoteUrl: c.remoteUrl, username: c.username, encrypted: c.encrypted } : null;
  });

  handle('sync:clear-credentials', (_e, id: string) => {
    const all = store.read();
    delete all[checked(id)];
    store.write(all);
  });

  handle('sync:request', async (_e, id: string, rawReq: unknown): Promise<NativeSyncResponse> => {
    const cred = get(id);
    const req = validateRequest(rawReq);
    let url = req.url;
    if (!isGitRequestFor(cred.remoteUrl, url)) throw new Error('EACCES: request is not for the configured repository');
    const headers = { ...filterRequestHeaders(req.headers), Authorization: basicAuth(cred.username, await decrypt(cred)) };
    for (let hop = 0; ; hop++) {
      const res = await net.fetch(url, {
        method: req.method,
        headers,
        body: req.body && req.method === 'POST' ? Buffer.from(req.body) : undefined,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
      } as RequestInit);
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const next = new URL(res.headers.get('location')!, url).toString();
        // Credentials follow a redirect only to the same repository endpoints on the same host.
        if (hop >= MAX_REDIRECTS || !isGitRequestFor(cred.remoteUrl, next)) throw new Error(`EACCES: the server redirected to ${new URL(next).host}, which is not the configured repository`);
        url = next;
        continue;
      }
      const length = Number(res.headers.get('content-length') ?? 0);
      if (length > MAX_RESPONSE_BYTES) throw new Error('EFBIG: response too large');
      const body = new Uint8Array(await res.arrayBuffer());
      if (body.length > MAX_RESPONSE_BYTES) throw new Error('EFBIG: response too large');
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => (outHeaders[k.toLowerCase()] = v));
      return { url, statusCode: res.status, statusMessage: res.statusText, headers: outHeaders, body };
    }
  });
}
