/*
 * The protocol every helper speaks (the test helper and the voice lab helper in voiceLab/).
 * Helper to host:
 *   ready { protocol: 1, engine, sampleRate, voices: [{ id, name, lang, description? }] }; an empty list keeps the catalog's voices
 *   loaded { loadSeconds?, mlxActiveGb?, netAttempts? }
 *   audio { id, seq, sampleRate } with a Float32 little-endian payload
 *   words { id, words: WordTiming[] }
 *   done { id, audioSeconds?, firstAudioSeconds?, wallSeconds?, netAttempts? }
 *   cancelled { id, found? }, sent at once on cancel; like done, it ends the request
 *   checked { id, text, seconds } answers check with what the recognizer heard
 *   error { id?, message }
 *   log { message } for diagnostics only. Keep note text out of logs.
 * Host to helper:
 *   load { modelDir, voice? }; the voice lets a helper warm up with it
 *   synth { id, text, voice, context?: { before?, after? }, attempt? }; attempt 1 retries a runaway chunk with a new random draw
 *   check { id, sampleRate } with a Float32 little-endian payload: transcribe one chunk (recognition helpers only)
 *   cancel { id }
 *   shutdown {}
 * Each header uses "t" for its message type. Send ready once at startup and loaded after load.
 * A helper exits when its stdin closes, so it never outlives the app.
 */

export const PROTOCOL_VERSION = 1;
export const MAX_HEADER_BYTES = 1 << 20;
export const MAX_PAYLOAD_BYTES = 64 << 20;

export interface Frame {
  header: Record<string, unknown> & { t: string };
  payload?: Uint8Array;
}

const PREFIX_BYTES = 8;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

export function isHeader(value: unknown): value is Frame['header'] {
  return !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Frame['header']).t === 'string';
}

function checkLengths(header: number, payload: number): void {
  if (header > MAX_HEADER_BYTES) throw new Error('Frame header exceeds size limit');
  if (payload > MAX_PAYLOAD_BYTES) throw new Error('Frame payload exceeds size limit');
}

export function encodeFrame(frame: Frame): Uint8Array {
  if (!isHeader(frame.header)) throw new Error('Frame header requires a message type');
  const header = new TextEncoder().encode(JSON.stringify(frame.header));
  const payloadLength = frame.payload?.byteLength ?? 0;
  checkLengths(header.byteLength, payloadLength);
  const bytes = new Uint8Array(PREFIX_BYTES + header.byteLength + payloadLength);
  const prefix = new DataView(bytes.buffer);
  prefix.setUint32(0, header.byteLength, true);
  prefix.setUint32(4, payloadLength, true);
  bytes.set(header, PREFIX_BYTES);
  if (frame.payload) bytes.set(frame.payload, PREFIX_BYTES + header.byteLength);
  return bytes;
}

export class FrameDecoder {
  private readonly prefix = new Uint8Array(PREFIX_BYTES);
  private target = this.prefix;
  private written = 0;
  private payloadLength = 0;
  private header?: Frame['header'];

  push(chunk: Uint8Array): Frame[] {
    const frames: Frame[] = [];
    let offset = 0;
    while (offset < chunk.byteLength || this.written === this.target.byteLength) {
      const count = Math.min(this.target.byteLength - this.written, chunk.byteLength - offset);
      this.target.set(chunk.subarray(offset, offset + count), this.written);
      this.written += count;
      offset += count;
      if (this.written < this.target.byteLength) break;

      const complete = this.target;
      this.written = 0;
      if (complete === this.prefix) {
        const view = new DataView(this.prefix.buffer);
        const headerLength = view.getUint32(0, true);
        this.payloadLength = view.getUint32(4, true);
        checkLengths(headerLength, this.payloadLength);
        this.target = new Uint8Array(headerLength);
      } else if (!this.header) {
        let header: unknown;
        try {
          header = JSON.parse(utf8.decode(complete));
        } catch {
          throw new Error('Invalid frame header JSON');
        }
        if (!isHeader(header)) throw new Error('Frame header requires a message type');
        if (this.payloadLength) {
          this.header = header;
          this.target = new Uint8Array(this.payloadLength);
        } else {
          frames.push({ header });
          this.target = this.prefix;
        }
      } else {
        frames.push({ header: this.header, payload: complete });
        this.header = undefined;
        this.target = this.prefix;
      }
    }
    return frames;
  }
}

export function floatsToBytes(samples: Float32Array): Uint8Array {
  if (littleEndian) return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const bytes = new Uint8Array(samples.byteLength);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) view.setFloat32(i * 4, samples[i], true);
  return bytes;
}

export function bytesToFloats(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 4) throw new Error('Float32 payload length must be a multiple of four');
  if (littleEndian && bytes.byteOffset % 4 === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
  const samples = new Float32Array(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getFloat32(i * 4, true);
  return samples;
}
