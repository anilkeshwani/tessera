import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { RemoteConnection } from '../../electron/remote/connection';
import { serveRemoteVaultFile } from '../../electron/remote/vaultProtocol';
import { buildServerBundle, connect, makeHome, tempDir, until } from './remote_testkit';

const BASE = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
const data = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251));
let conn: RemoteConnection;

beforeAll(async () => {
  await buildServerBundle();
  const vault = tempDir('tessera-proto-');
  fs.mkdirSync(path.join(vault, 'media'));
  fs.writeFileSync(path.join(vault, 'media', 'clip one.mp4'), data);
  fs.mkdirSync(path.join(vault, 'folder'));
  conn = await connect(vault, makeHome());
}, 30_000);
afterAll(() => conn?.close());

const req = (headers: Record<string, string> = {}, init: RequestInit = {}) => new Request('vault://v/media/clip%20one.mp4', { headers, ...init });
const bytes = async (r: Response) => Buffer.from(await r.arrayBuffer());

describe('vault:// for remote vaults', () => {
  it('serves the whole file with its type and length', async () => {
    const r = await serveRemoteVaultFile(conn, '/media/clip one.mp4', req(), BASE);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(r.headers.get('content-length')).toBe('3000');
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect((await bytes(r)).equals(data)).toBe(true);
  });

  it('serves ranges with 206 and Content-Range', async () => {
    const r = await serveRemoteVaultFile(conn, '/media/clip one.mp4', req({ range: 'bytes=100-199' }), BASE);
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 100-199/3000');
    expect(r.headers.get('content-length')).toBe('100');
    expect((await bytes(r)).equals(data.subarray(100, 200))).toBe(true);
    const tail = await serveRemoteVaultFile(conn, '/media/clip one.mp4', req({ range: 'bytes=-10' }), BASE);
    expect(tail.headers.get('content-range')).toBe('bytes 2990-2999/3000');
    expect((await bytes(tail)).equals(data.subarray(2990))).toBe(true);
  });

  it('answers 416, 404, 403 and HEAD like the local branch', async () => {
    const bad = await serveRemoteVaultFile(conn, '/media/clip one.mp4', req({ range: 'bytes=5000-6000' }), BASE);
    expect(bad.status).toBe(416);
    expect(bad.headers.get('content-range')).toBe('bytes */3000');
    expect((await serveRemoteVaultFile(conn, '/media/none.mp4', req(), BASE)).status).toBe(404);
    expect((await serveRemoteVaultFile(conn, '/folder', req(), BASE)).status).toBe(404);
    expect((await serveRemoteVaultFile(conn, '/../../etc/passwd', req(), BASE)).status).toBe(403);
    const head = await serveRemoteVaultFile(conn, '/media/clip one.mp4', req({}, { method: 'HEAD' }), BASE);
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('3000');
    expect(head.body).toBeNull();
  });

  it('answers 503 while offline', async () => {
    const offline = { state: 'offline' } as unknown as RemoteConnection;
    expect((await serveRemoteVaultFile(offline, '/a.png', req(), BASE)).status).toBe(503);
    expect((await serveRemoteVaultFile(null, '/a.png', req(), BASE)).status).toBe(503);
  });
});

/** A connection whose stream never ends, counting the chunks it produced. */
function endless() {
  const s = { produced: 0, cancelled: 0 };
  const conn = {
    state: 'connected',
    stat: async () => ({ type: 'file', size: 1 << 30, mtime: 1, ctime: 1 }),
    readStream: async (_p: string, range: { start?: number; end?: number; signal?: AbortSignal }) => {
      let stopped = false;
      range.signal?.addEventListener('abort', () => (stopped = true));
      return {
        size: 1 << 30,
        mtime: 1,
        stat: { type: 'file', size: 1 << 30, mtime: 1, ctime: 1 },
        start: range.start ?? 0,
        end: range.end ?? (1 << 30) - 1,
        chunks: (async function* () {
          while (!stopped) {
            s.produced++;
            yield new Uint8Array(1024);
          }
        })(),
        cancel: () => {
          stopped = true;
          s.cancelled++;
        },
      };
    },
  };
  return { s, conn: conn as unknown as RemoteConnection };
}

describe('vault:// remote streaming', () => {
  it('pulls chunks only as the reader asks and cancels the remote stream on abort', async () => {
    const { s, conn: c } = endless();
    const ac = new AbortController();
    const r = await serveRemoteVaultFile(c, '/big.mp4', req({}, { signal: ac.signal }), BASE);
    const reader = r.body!.getReader();
    await reader.read();
    await reader.read();
    await new Promise((res) => setTimeout(res, 20));
    expect(s.produced).toBeLessThanOrEqual(3);
    ac.abort();
    await until(() => s.cancelled > 0, 1000, 'cancel on abort');
  });

  it('cancels the remote stream when the body is dropped', async () => {
    const { s, conn: c } = endless();
    const r = await serveRemoteVaultFile(c, '/big.mp4', req({ range: 'bytes=0-1048575' }), BASE);
    expect(r.status).toBe(206);
    const reader = r.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(s.cancelled).toBe(1);
  });
});
