import { basicAuth, bodyIterator, collectBody, filterRequestHeaders, lowerHeaders, restrictToRemote } from '@/core/sync/http';
import { isGitRequestFor } from '@/core/sync/remoteUrl';
import type { GitHttpClient, GitHttpRequest, GitHttpResponse, SyncConfig } from '@/core/sync/types';
import { SHELL, type Platform } from '@/platform/platform';
import type { CredentialStore } from './credentials';

const MAX_REDIRECTS = 5;

export function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64decode(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Electron: the main process adds the credentials and performs the request (electron/net.ts). */
export function electronHttp(credentialId: string): GitHttpClient {
  const api = window.tesseraNative?.sync;
  if (!api) throw new Error('This version of the desktop app has no sync support.');
  return {
    async request(req: GitHttpRequest): Promise<GitHttpResponse> {
      const body = await collectBody(req.body);
      const res = await api.request(credentialId, { url: req.url, method: req.method ?? 'GET', headers: filterRequestHeaders(req.headers), body });
      return { url: res.url, method: req.method, statusCode: res.statusCode, statusMessage: res.statusMessage, headers: lowerHeaders(res.headers), body: bodyIterator(res.body) };
    },
  };
}

/**
 * Capacitor: native HTTP (no CORS). Bodies cross the bridge as base64 (`dataType: 'file'`), and
 * responses come back base64 with `responseType: 'arraybuffer'`. Error bodies may arrive as plain text.
 */
export function capacitorHttp(remoteUrl: string, auth: () => Promise<string>): GitHttpClient {
  return {
    async request(req: GitHttpRequest): Promise<GitHttpResponse> {
      assertRepoUrl(remoteUrl, req.url);
      const { CapacitorHttp } = await import('@capacitor/core');
      const body = await collectBody(req.body);
      const headers = { ...filterRequestHeaders(req.headers), Authorization: await auth() };
      let url = req.url;
      for (let hop = 0; ; hop++) {
        const res = await CapacitorHttp.request({
          url,
          method: req.method ?? 'GET',
          headers,
          ...(body ? { data: b64encode(body), dataType: 'file' as const } : {}),
          responseType: 'arraybuffer',
          connectTimeout: 30_000,
          readTimeout: 120_000,
          // Redirects are followed here, so the token only ever goes to the configured repository.
          disableRedirects: true,
        });
        const resHeaders = lowerHeaders(res.headers);
        if (res.status >= 300 && res.status < 400 && resHeaders.location) {
          const next = new URL(resHeaders.location, url).toString();
          if (hop >= MAX_REDIRECTS || !isGitRequestFor(remoteUrl, next)) throw new Error(`The server redirected to ${new URL(next).host}, which is not the configured repository.`);
          url = next;
          continue;
        }
        let data: Uint8Array;
        if (typeof res.data === 'string') {
          try {
            data = res.status < 400 ? b64decode(res.data) : new TextEncoder().encode(res.data);
          } catch {
            data = new TextEncoder().encode(res.data);
          }
        } else data = new TextEncoder().encode(JSON.stringify(res.data ?? ''));
        return { url, method: req.method, statusCode: res.status, statusMessage: String(res.status), headers: resHeaders, body: bodyIterator(data) };
      }
    },
  };
}

/** Every transport checks this itself before it attaches credentials, wrapped or not. */
function assertRepoUrl(remoteUrl: string, url: string): void {
  if (!isGitRequestFor(remoteUrl, url)) throw new Error('Blocked a request that does not go to the configured repository.');
}

/**
 * Browser: fetch through a CORS proxy, using isomorphic-git's convention of
 * `<proxy>/<host>/<path>`. Without a proxy the browser blocks git hosts, so sync is unavailable.
 * The upstream URL is checked before it is wrapped. Redirects are refused: a browser hides the
 * target of a redirect, so following one could carry the token to a host nobody checked.
 */
export function webHttp(remoteUrl: string, proxy: string, auth: () => Promise<string>): GitHttpClient {
  let p: URL;
  try {
    p = new URL(proxy.trim());
  } catch {
    throw new Error('The CORS proxy address is not valid.');
  }
  if (p.protocol !== 'https:' || p.username || p.password || p.search || p.hash) throw new Error('The CORS proxy must be a plain https:// address.');
  const base = `${p.origin}${p.pathname.replace(/\/+$/, '')}`;
  return {
    async request(req: GitHttpRequest): Promise<GitHttpResponse> {
      assertRepoUrl(remoteUrl, req.url);
      const body = await collectBody(req.body);
      const url = `${base}/${req.url.replace(/^https:\/\//, '')}`;
      let res: Response;
      try {
        res = await fetch(url, {
          method: req.method ?? 'GET',
          headers: { ...filterRequestHeaders(req.headers), Authorization: await auth() },
          body: body as BodyInit | undefined,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
        });
      } catch (err) {
        throw new Error(`The request through the CORS proxy failed. If the remote or proxy redirected the request, use the final URL of the repository and proxy. (${(err as Error)?.message ?? err})`);
      }
      return {
        url: req.url,
        method: req.method,
        statusCode: res.status,
        statusMessage: res.statusText,
        headers: lowerHeaders(res.headers),
        body: bodyIterator(new Uint8Array(await res.arrayBuffer())),
      };
    },
  };
}

/** The authenticated transport for this platform, limited to the configured repository. */
export function makeHttp(platform: Platform, config: SyncConfig, store: CredentialStore): GitHttpClient {
  const auth = async () => {
    const c = await store.load(config.credentialId);
    if (!c) throw new Error('No saved token for this vault. Open sync settings and enter it again.');
    return basicAuth(c.username, c.token);
  };
  let inner: GitHttpClient;
  if (platform.shell === 'electron') inner = electronHttp(config.credentialId);
  else if (SHELL === 'capacitor' && platform.shell === 'capacitor') inner = capacitorHttp(config.remoteUrl, auth);
  else {
    if (!config.corsProxy) throw new Error('Sync in a browser needs a CORS proxy. Add one in sync settings, or use the desktop or mobile app.');
    inner = webHttp(config.remoteUrl, config.corsProxy, auth);
  }
  return restrictToRemote(config.remoteUrl, inner);
}

/** Tokens to scrub from error messages: everything this device may hold for the vault. */
export async function secretsFor(config: SyncConfig, store: CredentialStore): Promise<string[]> {
  const c = await store.load(config.credentialId).catch(() => null);
  return c ? [c.token, basicAuth(c.username, c.token).slice(6)] : [];
}
