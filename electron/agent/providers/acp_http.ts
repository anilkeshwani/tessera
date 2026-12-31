import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isObject, type Json } from './json';

const MAX_BODY = 8 * 1024 * 1024;

export interface McpHttpServer {
  url: string;
  /** Value of the `Authorization` header every request needs. */
  authorization: string;
  close(): void;
}

function sameSecret(given: string | undefined, wanted: string): boolean {
  const [a, b] = [Buffer.from(given ?? ''), Buffer.from(wanted)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Resolves to null when the body is over the limit or the client went away. */
function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) resolve(null);
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
    req.on('close', () => resolve(null));
  });
}

/**
 * An MCP server on a loopback port, in the smallest form of the "streamable HTTP" transport: one JSON-RPC
 * message per POST and a plain JSON answer. `handle` answers a request and must not reject. Its signal aborts
 * when the client stops waiting.
 * Every local program and web page can reach the port, so the token, `Host` and `Origin` are checked.
 */
export async function startMcpHttpServer(handle: (request: Json, gone: AbortSignal) => Promise<Json>): Promise<McpHttpServer> {
  const authorization = `Bearer ${randomBytes(32).toString('hex')}`;
  let host = '';

  async function answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const end = (status: number, body?: Json) => {
      if (res.destroyed || res.writableEnded) return;
      // The rest of a refused body is not read, so the connection cannot be used again.
      if (status >= 400) res.setHeader('Connection', 'close');
      if (body) res.setHeader('Content-Type', 'application/json');
      res.writeHead(status).end(body ? JSON.stringify(body) : undefined);
    };
    if (req.headers.host !== host || req.headers.origin !== undefined) return end(403);
    if (!sameSecret(req.headers.authorization, authorization)) return end(401);
    if (req.url !== '/mcp') return end(404);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return end(405);
    }
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return end(413);
    const body = await readBody(req);
    if (body === null) return end(413);
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      return end(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (!isObject(message) || message.jsonrpc !== '2.0') return end(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    if (typeof message.method !== 'string' || message.id === undefined) return end(202);
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    end(200, await handle(message, gone.signal));
  }

  const server = http.createServer((req, res) => {
    answer(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `http://${host}/mcp`,
    authorization,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
