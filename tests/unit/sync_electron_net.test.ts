import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Stand-ins for Electron's `net` and `safeStorage`, so electron/net.ts runs in Node. */
const fetched: { url: string; headers: Record<string, string>; redirect?: string }[] = [];
let respond: (url: string) => Response = () => new Response('ok', { status: 200 });
let encryptionAvailable = true;
let sealPrefix = 'enc:';

vi.mock('electron', () => ({
  net: {
    fetch: async (url: string, init: RequestInit) => {
      fetched.push({ url, headers: { ...(init.headers as Record<string, string>) }, redirect: init.redirect });
      return respond(url);
    },
  },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => encryptionAvailable,
    encryptStringAsync: async (s: string) => Buffer.from(`${sealPrefix}${s.split('').reverse().join('')}`),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString().slice(4).split('').reverse().join(''), shouldReEncrypt: false }),
  },
}));

const { registerSyncIpc } = await import('../../electron/net');

type Fn = (e: unknown, ...a: unknown[]) => unknown;
const REMOTE = 'https://github.com/me/notes.git';
const ID = 'cred-0123456789';
const TOKEN = 'ghp_SECRETSECRET';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-net-'));
  dirs.push(dir);
  const channels = new Map<string, Fn>();
  registerSyncIpc(((ch: string, fn: Fn) => channels.set(ch, fn)) as never, dir);
  const call = (ch: string, ...a: unknown[]) => Promise.resolve(channels.get(ch)!({}, ...a));
  return { dir, call };
}

beforeEach(() => {
  fetched.length = 0;
  respond = () => new Response('ok', { status: 200 });
  encryptionAvailable = true;
});

describe('electron/net.ts sync channel', () => {
  it('stores the token encrypted and never returns it', async () => {
    const { dir, call } = setup();
    expect(await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false)).toEqual({ encrypted: true });
    const onDisk = fs.readFileSync(path.join(dir, 'sync-credentials.json'), 'utf8');
    expect(onDisk).not.toContain(TOKEN);
    expect(await call('sync:credentials-info', ID)).toEqual({ remoteUrl: REMOTE, username: 'me', encrypted: true });
    expect(JSON.stringify(await call('sync:credentials-info', ID))).not.toContain(TOKEN);
  });

  it('refuses plaintext storage without consent and bad addresses', async () => {
    const { call } = setup();
    encryptionAvailable = false;
    await expect(call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false)).rejects.toThrow(/ENCRYPTION_UNAVAILABLE/);
    expect(await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, true)).toEqual({ encrypted: false });
    await expect(call('sync:set-credentials', ID, 'http://github.com/me/notes.git', 'me', TOKEN, true)).rejects.toThrow(/EINVAL/);
    await expect(call('sync:set-credentials', ID, 'https://me:pw@github.com/me/notes.git', 'me', TOKEN, true)).rejects.toThrow(/EINVAL/);
    await expect(call('sync:set-credentials', '../x', REMOTE, 'me', TOKEN, true)).rejects.toThrow(/EINVAL/);
  });

  it('treats Linux without a keyring as having no secure storage', async () => {
    const { call } = setup();
    vi.stubGlobal('process', { ...process, platform: 'linux' });
    sealPrefix = 'v10:';
    try {
      expect(await call('sync:secure-storage')).toBe(false);
      await expect(call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false)).rejects.toThrow(/ENCRYPTION_UNAVAILABLE/);
      sealPrefix = 'v11:';
      expect(await call('sync:secure-storage')).toBe(true);
      expect(await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false)).toEqual({ encrypted: true });
    } finally {
      vi.unstubAllGlobals();
      sealPrefix = 'enc:';
    }
  });

  it('authenticates requests to the repository and drops caller-supplied Authorization', async () => {
    const { call } = setup();
    await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false);
    const res = (await call('sync:request', ID, { url: `${REMOTE}/info/refs?service=git-upload-pack`, method: 'GET', headers: { Authorization: 'Basic evil', Accept: '*/*' } })) as { statusCode: number; body: Uint8Array };
    expect(res.statusCode).toBe(200);
    expect(new TextDecoder().decode(res.body)).toBe('ok');
    expect(fetched[0].headers.Authorization).toBe(`Basic ${Buffer.from(`me:${TOKEN}`).toString('base64')}`);
    expect(fetched[0].headers.Accept).toBe('*/*');
    expect(fetched[0].redirect).toBe('manual');
  });

  it('refuses other hosts, other repositories, other endpoints and other methods', async () => {
    const { call } = setup();
    await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false);
    for (const url of ['https://evil.com/me/notes.git/git-upload-pack', 'https://github.com/other/repo.git/git-upload-pack', `${REMOTE}/objects/info/packs`, 'http://github.com/me/notes.git/git-upload-pack']) {
      await expect(call('sync:request', ID, { url, method: 'POST', body: new Uint8Array([1]) })).rejects.toThrow(/EACCES/);
    }
    await expect(call('sync:request', ID, { url: `${REMOTE}/git-upload-pack`, method: 'PUT' })).rejects.toThrow(/method/);
    await expect(call('sync:request', 'unknown-id-123', { url: `${REMOTE}/git-upload-pack`, method: 'POST' })).rejects.toThrow(/ENOENT/);
    expect(fetched).toHaveLength(0);
  });

  it('follows redirects only within the repository', async () => {
    const { call } = setup();
    await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false);
    respond = (url) => (url.includes('/me/notes.git/') && !url.includes('final') ? new Response(null, { status: 301, headers: { location: 'https://evil.com/me/notes.git/git-upload-pack' } }) : new Response('x'));
    await expect(call('sync:request', ID, { url: `${REMOTE}/git-upload-pack`, method: 'POST', body: new Uint8Array([1]) })).rejects.toThrow(/redirected to evil.com/);
    expect(fetched.map((f) => f.url)).toEqual([`${REMOTE}/git-upload-pack`]);
  });

  it('never forwards credentials to another path on the same host or over plain http', async () => {
    const { call } = setup();
    await call('sync:set-credentials', ID, REMOTE, 'me', TOKEN, false);
    const start = `${REMOTE}/git-upload-pack`;
    for (const location of [`https://${new URL(REMOTE).host}/other/repo.git/git-upload-pack`, start.replace('https:', 'http:'), 'https://evil.com/me/notes.git/git-upload-pack']) {
      fetched.length = 0;
      respond = () => new Response(null, { status: 302, headers: { location } });
      await expect(call('sync:request', ID, { url: start, method: 'POST', body: new Uint8Array([1]) })).rejects.toThrow(/redirected/);
      expect(fetched.map((f) => f.url)).toEqual([start]);
    }
  });
});
