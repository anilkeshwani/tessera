import { isGitRequestFor } from './remoteUrl';
import type { GitHttpClient, GitHttpRequest, GitHttpResponse } from './types';

/** Concatenates a request body that isomorphic-git hands over as chunks. */
export async function collectBody(body: GitHttpRequest['body']): Promise<Uint8Array | undefined> {
  if (!body) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    parts.push(chunk);
    size += chunk.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function* bodyIterator(data: Uint8Array): AsyncIterableIterator<Uint8Array> {
  if (data.length) yield data;
}

export function lowerHeaders(h: Record<string, string> | Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  if (typeof Headers !== 'undefined' && h instanceof Headers) {
    h.forEach((v, k) => (out[k.toLowerCase()] = v));
    return out;
  }
  for (const [k, v] of Object.entries(h as Record<string, string>)) out[k.toLowerCase()] = String(v);
  return out;
}

export function basicAuth(username: string, token: string): string {
  const bytes = new TextEncoder().encode(`${username || 'git'}:${token}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

/** Request headers a transport forwards. Everything else, including any Authorization header, is dropped. */
export const ALLOWED_REQUEST_HEADERS = new Set(['accept', 'content-type', 'git-protocol', 'user-agent']);

export function filterRequestHeaders(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) if (ALLOWED_REQUEST_HEADERS.has(k.toLowerCase())) out[k] = v;
  return out;
}

/**
 * Wraps a transport so it only ever talks to the configured repository: https, the same host and
 * the three smart-HTTP endpoints. Used on every platform in addition to the Electron main-process check.
 */
export function restrictToRemote(remoteUrl: string, inner: GitHttpClient): GitHttpClient {
  return {
    async request(req: GitHttpRequest): Promise<GitHttpResponse> {
      if (!isGitRequestFor(remoteUrl, req.url)) throw new Error('Blocked a request that does not go to the configured repository.');
      return inner.request(req);
    },
  };
}
