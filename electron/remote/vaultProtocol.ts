/**
 * The remote branch of the `vault://` handler: the same status codes and headers as the local
 * branch in main.ts, served from `readStream` with ranges. Node-only; no `electron`.
 */
import { mimeOf } from '../../src/core/fs/memory';
import { parseRange } from '../pathGuards';
import type { RemoteConn } from './manager';
import { normalizeVaultPath } from './manager';
import { ErrorCode, errorCode } from './protocol';

type StreamConn = Pick<RemoteConn, 'state' | 'stat' | 'readStream'>;

const status = (code: number, text: string, headers?: Record<string, string>) => new Response(text, { status: code, headers });

/**
 * Answers one request for `rel` from the vault behind `conn`. `base` holds the headers both
 * branches share. The body is pulled one chunk at a time, so the remote stream only advances as
 * the page reads, and it is cancelled when the request is aborted or the body is dropped.
 */
export async function serveRemoteVaultFile(conn: StreamConn | null, rel: string, req: Request, base: Record<string, string>): Promise<Response> {
  if (!conn || conn.state !== 'connected') return status(503, 'remote vault offline', { 'Retry-After': '5' });
  let p: string;
  try {
    p = normalizeVaultPath(rel);
  } catch {
    return status(403, 'forbidden');
  }
  const headers = { ...base, 'Content-Type': mimeOf(p.slice(p.lastIndexOf('/') + 1)) };
  const failure = (e: unknown) => {
    const code = errorCode(e);
    if (code === ErrorCode.EACCES || code === ErrorCode.EINVAL) return status(403, 'forbidden');
    if (code === ErrorCode.EDISCONNECTED) return status(503, 'remote vault offline', { 'Retry-After': '5' });
    return status(404, 'not found');
  };
  let size: number;
  try {
    const st = await conn.stat(p);
    if (!st || st.type !== 'file') return status(404, 'not found');
    size = st.size;
  } catch (e) {
    return failure(e);
  }
  const range = parseRange(req.headers.get('range'), size);
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  if (req.method === 'HEAD') {
    if (range) return new Response(null, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': String(range.end - range.start + 1) } });
    return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
  }
  let rs: Awaited<ReturnType<StreamConn['readStream']>>;
  try {
    rs = await conn.readStream(p, { ...(range ?? {}), signal: req.signal });
  } catch (e) {
    return failure(e);
  }
  const it = rs.chunks[Symbol.asyncIterator]();
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    rs.cancel();
    void it.return?.()?.catch?.(() => {});
  };
  req.signal?.addEventListener('abort', stop, { once: true });
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(ctrl) {
        try {
          const r = await it.next();
          if (r.done) {
            done = true;
            ctrl.close();
          } else ctrl.enqueue(r.value);
        } catch (e) {
          done = true;
          ctrl.error(e);
        }
      },
      cancel: stop,
    },
    { highWaterMark: 0 },
  );
  // The stream header comes from the open file handle, which can differ from the stat taken before it.
  const length = rs.end - rs.start + 1;
  if (range) return new Response(body, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${rs.start}-${rs.end}/${rs.size}`, 'Content-Length': String(Math.max(0, length)) } });
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(rs.size) } });
}
