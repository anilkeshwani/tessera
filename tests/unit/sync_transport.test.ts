import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpOptions, HttpResponse } from '@capacitor/core';
import { MemoryFS } from '../../src/core/fs/memory';
import { SyncEngine, writeSyncConfig } from '../../src/core/sync/engine';
import { loadGit } from '../../src/core/sync/gitApi';
import { basicAuth, bodyIterator, collectBody } from '../../src/core/sync/http';
import type { GitHttpClient } from '../../src/core/sync/types';
import { config, gitAvailable, makeBareRemote, REMOTE_URL, TOKEN, USER, type BareRemote } from './sync_testkit';

/**
 * Emulates the native side of CapacitorHttp as implemented in @capacitor/ios and @capacitor/android:
 * a `dataType: 'file'` body arrives base64-encoded, and `responseType: 'arraybuffer'` answers with
 * base64 for success and plain text for errors.
 */
let backend: GitHttpClient | null = null;
const calls: HttpOptions[] = [];
let redirectOnce: string | null = null;

vi.mock('@capacitor/core', () => ({
  CapacitorHttp: {
    async request(o: HttpOptions): Promise<HttpResponse> {
      calls.push(o);
      if (redirectOnce) {
        const location = redirectOnce;
        redirectOnce = null;
        return { status: 302, headers: { Location: location }, data: '', url: o.url };
      }
      const body = o.data ? Uint8Array.from(Buffer.from(o.data as string, 'base64')) : undefined;
      const res = await backend!.request({ url: o.url, method: o.method, headers: o.headers, body: body ? bodyIterator(body) : undefined });
      const bytes = (await collectBody(res.body)) ?? new Uint8Array();
      const data = res.statusCode < 400 ? Buffer.from(bytes).toString('base64') : new TextDecoder().decode(bytes);
      return { status: res.statusCode, headers: Object.fromEntries(Object.entries(res.headers ?? {}).map(([k, v]) => [k.replace(/^./, (c) => c.toUpperCase()), v])), data, url: o.url };
    },
  },
}));

const { capacitorHttp, electronHttp, webHttp, b64decode, b64encode } = await import('../../src/features/sync/transport');

const remotes: BareRemote[] = [];
afterEach(() => {
  remotes.splice(0).forEach((r) => r.cleanup());
  calls.length = 0;
  redirectOnce = null;
});

describe('base64 helpers', () => {
  it('round-trips binary data of any length', () => {
    for (const n of [0, 1, 2, 3, 100, 70000]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 37) % 256);
      expect([...b64decode(b64encode(data))]).toEqual([...data]);
    }
  });
});

describe.skipIf(!gitAvailable())('transports against the real git backend', () => {
  it('syncs two devices through the Capacitor native HTTP transport', async () => {
    const r = makeBareRemote();
    remotes.push(r);
    let sawAuth = 0;
    backend = {
      request: (req) => {
        if (req.headers?.Authorization === basicAuth(USER, TOKEN)) sawAuth++;
        return r.http.request(req);
      },
    };
    const http = capacitorHttp(REMOTE_URL, async () => basicAuth(USER, TOKEN));
    const git = await loadGit();
    const a = new MemoryFS('A', { 'n.md': 'hello\n', 'img.bin': '\u0000\u0001binary' });
    await writeSyncConfig(a, config('A'));
    await new SyncEngine({ git, fs: a, config: config('A'), http }).sync();
    const b = new MemoryFS('B');
    await new SyncEngine({ git, fs: b, config: config('B'), http }).sync();
    expect(await b.readText('n.md')).toBe('hello\n');
    expect(sawAuth).toBe(calls.length);
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.dataType).toBe('file');
    expect(post.responseType).toBe('arraybuffer');
    expect(post.disableRedirects).toBe(true);
  });

  it('follows a redirect within the repository and refuses one to another host', async () => {
    const r = makeBareRemote();
    remotes.push(r);
    backend = r.http;
    const http = capacitorHttp(REMOTE_URL, async () => basicAuth(USER, TOKEN));
    redirectOnce = `${REMOTE_URL}/info/refs?service=git-upload-pack`;
    const ok = await http.request({ url: `${REMOTE_URL}/info/refs?service=git-upload-pack`, method: 'GET' });
    expect(ok.statusCode).toBe(200);
    redirectOnce = 'https://attacker.example/steal/info/refs?service=git-upload-pack';
    await expect(http.request({ url: `${REMOTE_URL}/info/refs?service=git-upload-pack`, method: 'GET' })).rejects.toThrow(/not the configured repository/);
    expect(calls.map((c) => c.url)).not.toContain('https://attacker.example/steal/info/refs?service=git-upload-pack');
  });

  it('never sends Capacitor credentials to another host, another path or plain http', async () => {
    const r = makeBareRemote();
    remotes.push(r);
    backend = r.http;
    const http = capacitorHttp(REMOTE_URL, async () => basicAuth(USER, TOKEN));
    const start = `${REMOTE_URL}/info/refs?service=git-upload-pack`;
    for (const target of ['https://attacker.example/me/notes.git/info/refs?service=git-upload-pack', 'https://git.example.test/other/repo.git/info/refs?service=git-upload-pack', 'http://git.example.test/me/notes.git/info/refs?service=git-upload-pack']) {
      calls.length = 0;
      redirectOnce = target;
      await expect(http.request({ url: start, method: 'GET' })).rejects.toThrow(/not the configured repository/);
      expect(calls.map((c) => c.url)).toEqual([start]);
    }
    for (const url of ['https://attacker.example/me/notes.git/git-upload-pack', 'https://git.example.test/other/repo.git/git-upload-pack', 'http://git.example.test/me/notes.git/git-upload-pack']) {
      await expect(http.request({ url, method: 'POST' })).rejects.toThrow(/configured repository/);
    }
    expect(calls.map((c) => c.url)).toEqual([start]);
  });

  it('sends Electron requests to the main process without credentials and with a flat body', async () => {
    const r = makeBareRemote();
    remotes.push(r);
    const seen: { id: string; auth: boolean; body: boolean }[] = [];
    (globalThis as { window?: unknown }).window = {
      tesseraNative: {
        sync: {
          async request(id: string, req: { url: string; method?: string; headers?: Record<string, string>; body?: Uint8Array }) {
            seen.push({ id, auth: Object.keys(req.headers ?? {}).some((k) => k.toLowerCase() === 'authorization'), body: req.body === undefined || req.body instanceof Uint8Array });
            // Stands in for electron/net.ts, which adds the credentials in the main process.
            const res = await r.http.request({ ...req, body: req.body ? bodyIterator(req.body) : undefined });
            return { url: res.url, statusCode: res.statusCode, statusMessage: res.statusMessage, headers: res.headers ?? {}, body: (await collectBody(res.body)) ?? new Uint8Array() };
          },
        },
      },
    };
    try {
      const http = electronHttp('cred-1234567890');
      const git = await loadGit();
      const a = new MemoryFS('A', { 'n.md': 'x\n' });
      await writeSyncConfig(a, config('A'));
      const res = await new SyncEngine({ git, fs: a, config: config('A'), http }).sync();
      expect(res.pushed).toBe(true);
      expect(seen.length).toBeGreaterThan(1);
      expect(seen.every((s) => s.id === 'cred-1234567890' && !s.auth && s.body)).toBe(true);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });
});

describe('browser transport through a CORS proxy', () => {
  const fetched: { url: string; init: RequestInit }[] = [];
  let reply: () => Promise<Response> = async () => new Response('ok');
  afterEach(() => {
    vi.unstubAllGlobals();
    fetched.length = 0;
    reply = async () => new Response('ok');
  });
  const http = () => {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      fetched.push({ url, init });
      return reply();
    });
    return webHttp(REMOTE_URL, 'https://proxy.example/cors/', async () => basicAuth(USER, TOKEN));
  };

  it('wraps repository URLs, authenticates them and refuses redirects', async () => {
    const res = await http().request({ url: `${REMOTE_URL}/info/refs?service=git-upload-pack`, method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(fetched).toHaveLength(1);
    expect(fetched[0].url).toBe('https://proxy.example/cors/git.example.test/me/notes.git/info/refs?service=git-upload-pack');
    expect(fetched[0].init.redirect).toBe('error');
    expect(fetched[0].init.credentials).toBe('omit');
    expect((fetched[0].init.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
  });

  it('turns a refused redirect into a readable error without the token', async () => {
    const client = http();
    reply = async () => {
      throw new TypeError('Failed to fetch');
    };
    const err = (await client.request({ url: `${REMOTE_URL}/git-upload-pack`, method: 'POST' }).catch((e) => e)) as Error;
    expect(err.message).toMatch(/redirected the request, use the final URL/);
    expect(err.message).not.toContain(TOKEN);
  });

  it('never sends credentials to another host, another path or plain http', async () => {
    const client = http();
    for (const url of ['https://attacker.example/me/notes.git/git-upload-pack', 'https://git.example.test/other/repo.git/git-upload-pack', 'http://git.example.test/me/notes.git/git-upload-pack']) {
      await expect(client.request({ url, method: 'POST' })).rejects.toThrow(/configured repository/);
    }
    expect(fetched).toHaveLength(0);
  });

  it('accepts only a plain https proxy', () => {
    for (const proxy of ['http://proxy.example', 'https://u:p@proxy.example', 'https://proxy.example/?x=1', 'ftp://proxy.example', 'not a url']) {
      expect(() => webHttp(REMOTE_URL, proxy, async () => ''), proxy).toThrow(/CORS proxy/);
    }
  });
});
