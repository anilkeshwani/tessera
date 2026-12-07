/**
 * Frame layout (all integers big-endian):
 *
 *   u32 length of everything after this field
 *   u8  type (FrameType)
 *   u8  flags (bit 0: payload is raw-deflate compressed)
 *   u32 request or stream id
 *   u32 header length
 *   ... header, UTF-8 JSON (may be empty, read as null)
 *   ... payload, the rest of the frame
 */
import zlib from 'node:zlib';
import { COMPRESS_MIN, FLAG_DEFLATE, FRAME_FIXED, FrameType, MAX_FRAME } from './protocol';

export interface Frame {
  type: FrameType;
  id: number;
  header: unknown;
  /** Always decompressed. */
  payload: Buffer;
}

export interface EncodeOptions {
  /** Default true: payloads over `COMPRESS_MIN` bytes are deflated when that makes them smaller. */
  compress?: boolean;
}

export class FrameError extends Error {
  readonly code = 'EPROTO';
}

const EMPTY = Buffer.alloc(0);
const VALID_TYPES = new Set<number>(Object.values(FrameType));

export function encodeFrame(type: FrameType, id: number, header?: unknown, payload?: Uint8Array, opts: EncodeOptions = {}): Buffer {
  const h = header === undefined ? EMPTY : Buffer.from(JSON.stringify(header), 'utf8');
  let p: Buffer = payload ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength) : EMPTY;
  let flags = 0;
  if (opts.compress !== false && p.length > COMPRESS_MIN) {
    const z = zlib.deflateRawSync(p, { level: 6 });
    if (z.length < p.length) {
      p = z;
      flags |= FLAG_DEFLATE;
    }
  }
  const length = FRAME_FIXED + h.length + p.length;
  if (length > MAX_FRAME) throw new FrameError(`EPROTO: frame of ${length} bytes exceeds the ${MAX_FRAME} byte limit`);
  const head = Buffer.allocUnsafe(4 + FRAME_FIXED);
  head.writeUInt32BE(length, 0);
  head.writeUInt8(type, 4);
  head.writeUInt8(flags, 5);
  head.writeUInt32BE(id >>> 0, 6);
  head.writeUInt32BE(h.length, 10);
  return Buffer.concat([head, h, p], 4 + length);
}

/**
 * Incremental decoder: feed it bytes in any split, get whole frames back. Throws `FrameError` on a
 * length over `MAX_FRAME`, an unknown type, bad header JSON or a payload that inflates past the
 * limit; the caller must then drop the connection, since the stream position is lost.
 */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private failed = false;

  push(data: Uint8Array): Frame[] {
    if (this.failed) throw new FrameError('EPROTO: decoder already failed');
    if (data.length) {
      this.chunks.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      this.buffered += data.length;
    }
    const out: Frame[] = [];
    try {
      for (;;) {
        if (this.buffered < 4) break;
        const length = this.peekLength();
        if (length > MAX_FRAME) throw new FrameError(`EPROTO: frame length ${length} exceeds the ${MAX_FRAME} byte limit`);
        if (length < FRAME_FIXED) throw new FrameError(`EPROTO: frame length ${length} is too short`);
        if (this.buffered < 4 + length) break;
        out.push(this.parse(this.take(4 + length)));
      }
    } catch (e) {
      this.failed = true;
      throw e;
    }
    return out;
  }

  /** Bytes held while waiting for the rest of a frame. */
  get pending(): number {
    return this.buffered;
  }

  private peekLength(): number {
    const first = this.chunks[0];
    if (first.length >= 4) return first.readUInt32BE(0);
    return this.take(4, true).readUInt32BE(0);
  }

  private take(n: number, peek = false): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.buffered);
    const out = all.subarray(0, n);
    if (peek) {
      this.chunks = [all];
      return out;
    }
    const rest = all.subarray(n);
    this.chunks = rest.length ? [rest] : [];
    this.buffered = rest.length;
    return out;
  }

  private parse(buf: Buffer): Frame {
    const type = buf.readUInt8(4);
    const flags = buf.readUInt8(5);
    const id = buf.readUInt32BE(6);
    const hlen = buf.readUInt32BE(10);
    if (!VALID_TYPES.has(type)) throw new FrameError(`EPROTO: unknown frame type ${type}`);
    if (14 + hlen > buf.length) throw new FrameError('EPROTO: header length runs past the frame');
    let header: unknown = null;
    if (hlen) {
      try {
        header = JSON.parse(buf.toString('utf8', 14, 14 + hlen));
      } catch {
        throw new FrameError('EPROTO: frame header is not valid JSON');
      }
    }
    // Copied so a held payload does not pin the whole receive buffer.
    let payload = Buffer.from(buf.subarray(14 + hlen));
    if (flags & FLAG_DEFLATE) {
      try {
        payload = zlib.inflateRawSync(payload, { maxOutputLength: MAX_FRAME });
      } catch (e) {
        throw new FrameError(`EPROTO: payload does not inflate within the frame limit (${(e as Error).message})`);
      }
    }
    return { type: type as FrameType, id, header, payload };
  }
}
