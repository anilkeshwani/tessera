import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { encodeFrame, FrameDecoder, FrameError } from '../../electron/remote/framing';
import { FLAG_DEFLATE, FrameType, MAX_FRAME } from '../../electron/remote/protocol';

const text = Buffer.from('# Note\n\n' + 'Some repeated text that compresses well. '.repeat(200));

describe('remote framing', () => {
  it('round-trips frames split at every byte boundary', () => {
    const frames = [
      encodeFrame(FrameType.Request, 1, { m: 'fs.stat', a: { path: 'a.md' } }),
      encodeFrame(FrameType.Response, 1, { v: null }, text),
      encodeFrame(FrameType.Chunk, 3, undefined, new Uint8Array([1, 2, 3])),
      encodeFrame(FrameType.Pong, 0),
    ];
    const wire = Buffer.concat(frames);
    for (let cut = 0; cut <= wire.length; cut++) {
      const d = new FrameDecoder();
      const got = [...d.push(wire.subarray(0, cut)), ...d.push(wire.subarray(cut))];
      expect(got.map((f) => f.type)).toEqual([1, 2, 5, 9]);
      expect(got[0].header).toEqual({ m: 'fs.stat', a: { path: 'a.md' } });
      expect(got[1].payload.equals(text)).toBe(true);
      expect([...got[2].payload]).toEqual([1, 2, 3]);
      expect(got[3].header).toBeNull();
      expect(d.pending).toBe(0);
    }
  });

  it('decodes byte by byte', () => {
    const wire = encodeFrame(FrameType.Event, 0, { v: { git: 'changed' } }, text);
    const d = new FrameDecoder();
    const got = [];
    for (const b of wire) got.push(...d.push(Buffer.from([b])));
    expect(got).toHaveLength(1);
    expect(got[0].header).toEqual({ v: { git: 'changed' } });
  });

  it('compresses large compressible payloads and leaves small or incompressible ones alone', () => {
    const big = encodeFrame(FrameType.Chunk, 1, undefined, text);
    expect(big.readUInt8(5) & FLAG_DEFLATE).toBe(FLAG_DEFLATE);
    expect(big.length).toBeLessThan(text.length);
    const skipped = encodeFrame(FrameType.Chunk, 1, undefined, text, { compress: false });
    expect(skipped.readUInt8(5)).toBe(0);
    const small = encodeFrame(FrameType.Chunk, 1, undefined, Buffer.from('tiny'));
    expect(small.readUInt8(5)).toBe(0);
    const noisy = encodeFrame(FrameType.Chunk, 1, undefined, crypto.randomBytes(8192));
    expect(noisy.readUInt8(5)).toBe(0);
    for (const f of [big, skipped, small]) expect(new FrameDecoder().push(f)[0].payload.length).toBeGreaterThan(0);
    expect(new FrameDecoder().push(big)[0].payload.equals(text)).toBe(true);
  });

  it('rejects a length over the limit before buffering the frame', () => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(MAX_FRAME + 1);
    const d = new FrameDecoder();
    expect(() => d.push(head)).toThrow(FrameError);
    expect(() => d.push(Buffer.alloc(1))).toThrow(/already failed/);
  });

  it('refuses to encode an oversize frame', () => {
    expect(() => encodeFrame(FrameType.Chunk, 1, undefined, Buffer.alloc(MAX_FRAME), { compress: false })).toThrow(/exceeds/);
  });

  it('rejects bad header JSON, an unknown type and a header longer than the frame', () => {
    const good = encodeFrame(FrameType.Request, 1, { m: 'x' });
    const badJson = Buffer.from(good);
    badJson[14] = 0x7b + 1; // '|' instead of '{'
    expect(() => new FrameDecoder().push(badJson)).toThrow(/not valid JSON/);
    const badType = Buffer.from(good);
    badType[4] = 42;
    expect(() => new FrameDecoder().push(badType)).toThrow(/unknown frame type/);
    const badHlen = Buffer.from(good);
    badHlen.writeUInt32BE(9999, 10);
    expect(() => new FrameDecoder().push(badHlen)).toThrow(/header length/);
  });

  it('caps inflation so a compressed bomb cannot exceed the frame limit', () => {
    const bomb = zlib.deflateRawSync(Buffer.alloc(MAX_FRAME * 4));
    const frame = Buffer.concat([Buffer.alloc(14), bomb]);
    frame.writeUInt32BE(frame.length - 4, 0);
    frame.writeUInt8(FrameType.Chunk, 4);
    frame.writeUInt8(FLAG_DEFLATE, 5);
    frame.writeUInt32BE(1, 6);
    frame.writeUInt32BE(0, 10);
    expect(() => new FrameDecoder().push(frame)).toThrow(/inflate/);
  });
});
