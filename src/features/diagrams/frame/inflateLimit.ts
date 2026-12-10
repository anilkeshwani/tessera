/**
 * The engine inflates compressed pages with no output limit, on the app's renderer thread. This
 * replaces `Graph.decompress` with a streaming inflate that stops past `limit` bytes, so a small
 * hostile page cannot stall or crash the app; pages selected later and imports go through it too.
 */
declare const Graph: any;
declare const pako: any;

export const INFLATE_LIMIT = 32 * 1024 * 1024;
let limit = INFLATE_LIMIT;

/** 0 lifts the limit, for a diagram the user chose to open anyway. */
export function setInflateLimit(bytes: number): void {
  limit = bytes > 0 ? bytes : Infinity;
}

export function boundedInflate(bytes: Uint8Array, raw: boolean, max = limit): Uint8Array {
  const inf = new pako.Inflate({ raw, chunkSize: 64 * 1024 });
  const parts: Uint8Array[] = [];
  let total = 0;
  inf.onData = (chunk: Uint8Array) => {
    total += chunk.length;
    if (total > max) throw new Error('This diagram is too large to open: a compressed page expands past the limit.');
    parts.push(chunk);
  };
  inf.onEnd = () => {};
  inf.push(bytes, true);
  if (inf.err) throw new Error(inf.msg || 'A compressed page could not be read.');
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function installInflateLimit(): void {
  if (typeof Graph === 'undefined' || typeof pako === 'undefined') return;
  Graph.decompress = function (data: string, inflate?: boolean, checked?: boolean): string {
    if (data == null || data.length === 0) return data;
    const bytes = Graph.stringToArrayBuffer(atob(data));
    const inflated = decodeURIComponent(new TextDecoder().decode(boundedInflate(bytes, !inflate)));
    return checked ? inflated : Graph.zapGremlins(inflated);
  };
}
