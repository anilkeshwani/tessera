import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

/**
 * Unpacks the two archive kinds a read aloud runtime is made of: wheels (zip) and the CPython
 * build (tar.gz). The archive is checked against its SHA-256 before it gets here, and the readers
 * still trust nothing in it: every name must stay inside the target folder, links and devices are
 * never created, sizes are capped, and nothing in the archive is run. The target folder must not
 * exist; the reader makes it, so no file is ever written through something already on disk.
 */

export interface UnpackOptions {
  /** The most files the archive may hold. */
  maxFiles: number;
  /** The most bytes the unpacked files may take. */
  maxBytes: number;
  /** Entries left out, by their checked name, for example a wheel's scripts. */
  skip?: (name: string) => boolean;
  /** The most bytes skipped entries and link bodies may hold; `maxBytes` and one megabyte when left out. */
  maxSkippedBytes?: number;
  /**
   * The archive's SHA-256. When given, the open archive is hashed before anything is unpacked, so
   * a file swapped in after the download was verified is refused.
   */
  sha256?: string;
  signal?: AbortSignal;
}

export interface UnpackResult {
  files: number;
  bytes: number;
  /** Symbolic and hard links the archive held; none is created. */
  skippedLinks: number;
}

const MAX_DEPTH = 32;
/** Folders an archive may add beyond one per file, for the few that hold empty folders. */
const SPARE_DIRS = 64;
const SPARE_SKIPPED_BYTES = 1024 * 1024;
const MAX_SEGMENT = 255;
const MAX_PATH = 1024;

/**
 * The parts of an entry name that is safe to create under the target folder. Throws for an
 * absolute path, a `..` or `.` part, a backslash, a control character or a name that is too long.
 */
export function entryParts(raw: string): string[] {
  let name = raw;
  while (name.startsWith('./')) name = name.slice(2);
  if (name.endsWith('/')) name = name.slice(0, -1);
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > MAX_PATH || /[\u0000-\u001f\u007f\\]/.test(name)) throw new Error(`Unsafe archive entry name: ${JSON.stringify(raw.slice(0, 80))}`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new Error(`Archive entry has an absolute path: ${JSON.stringify(raw.slice(0, 80))}`);
  const parts = name.split('/');
  if (parts.length > MAX_DEPTH) throw new Error('Archive entry is nested too deep');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.length > MAX_SEGMENT) throw new Error(`Unsafe archive entry name: ${JSON.stringify(raw.slice(0, 80))}`);
  }
  return parts;
}

/** How a name compares on a disk that ignores case and Unicode form, as the default Mac disk does. */
const nameKey = (parts: string[]) => parts.join('/').normalize('NFC').toLowerCase();

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('Unpacking aborted');
    error.name = 'AbortError';
    throw error;
  }
}

/** Creates the target folder and the files and folders of one archive under it, refusing clashes. */
class Target {
  private readonly dirs = new Set<string>();
  private readonly files = new Set<string>();
  private count = 0;
  private bytes = 0;
  private skipped = 0;

  private constructor(private readonly root: string, private readonly opts: UnpackOptions) {}

  static async create(root: string, opts: UnpackOptions): Promise<Target> {
    // Not recursive: an existing folder (or a link someone put there) is an error.
    await mkdir(root, { mode: 0o755 });
    return new Target(root, opts);
  }

  async dir(parts: string[]): Promise<string> {
    let current = this.root;
    for (let i = 0; i < parts.length; i++) {
      const key = nameKey(parts.slice(0, i + 1));
      if (this.files.has(key)) throw new Error(`Archive entry clashes with a file: ${parts.join('/')}`);
      current = path.join(current, parts[i]);
      if (this.dirs.has(key)) continue;
      // Folders count too: an archive of nothing but folders would otherwise fill the disk's index.
      if (this.dirs.size >= this.opts.maxFiles + SPARE_DIRS) throw new Error('Archive holds more folders than declared');
      // The folder is new on disk because every folder under the root is made here.
      await mkdir(current, { mode: 0o755 });
      this.dirs.add(key);
    }
    return current;
  }

  /** Reserves a file of `size` bytes and opens it. The caller writes exactly that many bytes. */
  async file(parts: string[], size: number, executable: boolean): Promise<FileHandle> {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Archive entry has an invalid size');
    this.count++;
    this.bytes += size;
    if (this.count > this.opts.maxFiles) throw new Error('Archive holds more files than declared');
    if (this.bytes > this.opts.maxBytes) throw new Error('Archive unpacks to more bytes than declared');
    const key = nameKey(parts);
    if (this.files.has(key) || this.dirs.has(key)) throw new Error(`Archive holds a name twice: ${parts.join('/')}`);
    const dir = await this.dir(parts.slice(0, -1));
    this.files.add(key);
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    return open(path.join(dir, parts[parts.length - 1]), flags, executable ? 0o755 : 0o644);
  }

  /** Counts bytes that are read and thrown away, so a small archive cannot keep the reader busy. */
  skip(size: number): void {
    this.skipped += size;
    if (this.skipped > (this.opts.maxSkippedBytes ?? this.opts.maxBytes + SPARE_SKIPPED_BYTES)) throw new Error('Archive holds more skipped data than allowed');
  }

  result(skippedLinks: number): UnpackResult {
    return { files: this.count, bytes: this.bytes, skippedLinks };
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const nativeCrc = (zlib as { crc32?: (data: Buffer, value?: number) => number }).crc32;

function crc32(data: Buffer, value: number): number {
  if (nativeCrc) return nativeCrc(data, value);
  let c = ~value >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Hashes the open archive, so the bytes that are unpacked are the bytes that were checked. */
async function checkSha256(handle: FileHandle, size: number, sha256: string | undefined, signal?: AbortSignal): Promise<void> {
  if (sha256 === undefined) return;
  const hash = createHash('sha256');
  for await (const piece of slice(handle, 0, size)) {
    checkAbort(signal);
    hash.update(piece);
  }
  if (hash.digest('hex') !== sha256.toLowerCase()) throw new Error('Archive does not match its checksum');
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const ZIP64_LOCATOR = 0x07064b50;
const MAX_CENTRAL_BYTES = 64 * 1024 * 1024;

interface ZipEntry {
  name: string;
  rawName: Buffer;
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
  /** Unix file mode, or 0 when the archive was not made on Unix. */
  mode: number;
}

async function readExact(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buf, got, length - got, position + got);
    if (!bytesRead) throw new Error('Archive is cut short');
    got += bytesRead;
  }
  return buf;
}

async function zipEntries(handle: FileHandle, fileSize: number): Promise<{ entries: ZipEntry[]; centralOffset: number }> {
  if (fileSize < 22) throw new Error('Not a zip archive');
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readExact(handle, fileSize - tailLength, tailLength);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error('Not a zip archive');
  if (at >= 20 && tail.readUInt32LE(at - 20) === ZIP64_LOCATOR) throw new Error('Zip64 archives are not supported');
  const disk = tail.readUInt16LE(at + 4);
  const count = tail.readUInt16LE(at + 10);
  const centralSize = tail.readUInt32LE(at + 12);
  const centralOffset = tail.readUInt32LE(at + 16);
  if (disk !== 0 || tail.readUInt16LE(at + 6) !== 0 || tail.readUInt16LE(at + 8) !== count) throw new Error('Multi-part zip archives are not supported');
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error('Zip64 archives are not supported');
  if (centralSize > MAX_CENTRAL_BYTES || centralOffset + centralSize > fileSize - tailLength + at) throw new Error('Invalid zip directory');
  const central = await readExact(handle, centralOffset, centralSize);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > central.length || central.readUInt32LE(p) !== CENTRAL) throw new Error('Invalid zip directory');
    const madeBy = central.readUInt16LE(p + 4);
    const flags = central.readUInt16LE(p + 8);
    const nameLength = central.readUInt16LE(p + 28);
    const extraLength = central.readUInt16LE(p + 30);
    const commentLength = central.readUInt16LE(p + 32);
    if (p + 46 + nameLength + extraLength + commentLength > central.length) throw new Error('Invalid zip directory');
    if (flags & 0x1) throw new Error('Encrypted zip entries are not supported');
    const rawName = central.subarray(p + 46, p + 46 + nameLength);
    // Without the UTF-8 flag other zip readers decode the name as code page 437, so only ASCII is the same name everywhere.
    if (!(flags & 0x800) && rawName.some((b) => b > 0x7f)) throw new Error('Zip entry name is not ASCII and not marked as UTF-8');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(rawName);
    const entry: ZipEntry = {
      name, rawName,
      method: central.readUInt16LE(p + 10),
      crc: central.readUInt32LE(p + 16),
      packed: central.readUInt32LE(p + 20),
      size: central.readUInt32LE(p + 24),
      offset: central.readUInt32LE(p + 42),
      mode: madeBy >> 8 === 3 ? central.readUInt32LE(p + 38) >>> 16 : 0,
    };
    if (entry.packed === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff) throw new Error('Zip64 archives are not supported');
    entries.push(entry);
    p += 46 + nameLength + extraLength + commentLength;
  }
  if (p !== central.length) throw new Error('Invalid zip directory');
  return { entries, centralOffset };
}

/** The bytes of one zip member as stored, read in pieces from the archive. */
async function* slice(handle: FileHandle, start: number, length: number): AsyncGenerator<Buffer> {
  const step = 256 * 1024;
  for (let done = 0; done < length;) {
    const piece = await readExact(handle, start + done, Math.min(step, length - done));
    done += piece.length;
    yield piece;
  }
}

/**
 * Unpacks a zip archive (a wheel) into `dest`, which must not exist. Only the central directory
 * decides what is in the archive; each local header must name the same file. Stored and deflated
 * members are read, each checked against its declared size and CRC-32. Links, devices, encrypted
 * members and zip64 are refused.
 */
export async function unpackZip(archive: string, dest: string, opts: UnpackOptions): Promise<UnpackResult> {
  const handle = await open(archive, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size: fileSize } = await handle.stat();
    await checkSha256(handle, fileSize, opts.sha256, opts.signal);
    const { entries, centralOffset } = await zipEntries(handle, fileSize);
    // Check every name and the totals before anything is written.
    const plan: { entry: ZipEntry; parts: string[]; isDir: boolean }[] = [];
    let files = 0;
    let bytes = 0;
    for (const entry of entries) {
      const parts = entryParts(entry.name);
      const isDir = entry.name.endsWith('/');
      const type = entry.mode & 0o170000;
      if (type && type !== (isDir ? 0o040000 : 0o100000)) throw new Error(`Zip entry is not a plain file or folder: ${entry.name}`);
      if (entry.method !== 0 && entry.method !== 8) throw new Error(`Unsupported zip compression in ${entry.name}`);
      if (isDir && entry.size) throw new Error(`Zip folder entry has data: ${entry.name}`);
      if (entry.method === 0 && entry.packed !== entry.size) throw new Error(`Invalid stored zip entry: ${entry.name}`);
      if (opts.skip?.(parts.join('/'))) continue;
      if (!isDir) {
        files++;
        bytes += entry.size;
      }
      plan.push({ entry, parts, isDir });
    }
    if (files > opts.maxFiles) throw new Error('Archive holds more files than declared');
    if (bytes > opts.maxBytes) throw new Error('Archive unpacks to more bytes than declared');

    const target = await Target.create(dest, opts);
    for (const { entry, parts, isDir } of plan) {
      checkAbort(opts.signal);
      if (isDir) {
        await target.dir(parts);
        continue;
      }
      if (entry.offset + 30 > centralOffset) throw new Error(`Invalid zip entry offset: ${entry.name}`);
      const local = await readExact(handle, entry.offset, 30);
      if (local.readUInt32LE(0) !== LOCAL) throw new Error(`Invalid zip entry header: ${entry.name}`);
      const nameLength = local.readUInt16LE(26);
      const start = entry.offset + 30 + nameLength + local.readUInt16LE(28);
      if (nameLength !== entry.rawName.length || start + entry.packed > centralOffset) throw new Error(`Invalid zip entry header: ${entry.name}`);
      if (!(await readExact(handle, entry.offset + 30, nameLength)).equals(entry.rawName)) throw new Error(`Zip entry name differs from the directory: ${entry.name}`);
      const out = await target.file(parts, entry.size, (entry.mode & 0o111) !== 0);
      try {
        let total = 0;
        let crc = 0;
        // Counts and checksums what is written, and stops a member that inflates past its declared size.
        const write = async (data: AsyncIterable<Buffer>) => {
          for await (const chunk of data) {
            total += chunk.length;
            if (total > entry.size) throw new Error(`Zip entry is larger than declared: ${entry.name}`);
            crc = crc32(chunk, crc);
            await out.writeFile(chunk);
          }
        };
        const packed = slice(handle, start, entry.packed);
        if (entry.method === 8) await pipeline(packed, zlib.createInflateRaw(), write, { signal: opts.signal });
        else await pipeline(packed, write, { signal: opts.signal });
        if (total !== entry.size) throw new Error(`Zip entry is smaller than declared: ${entry.name}`);
        if (crc !== entry.crc) throw new Error(`Zip entry fails its checksum: ${entry.name}`);
      } finally {
        await out.close();
      }
    }
    return target.result(0);
  } finally {
    await handle.close();
  }
}

const BLOCK = 512;

function tarString(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return new TextDecoder('utf-8', { fatal: true }).decode(end < 0 ? field : field.subarray(0, end));
}

function tarNumber(block: Buffer, start: number, length: number): number {
  if (block[start] & 0x80) throw new Error('Tar entry is too large');
  const text = block.subarray(start, start + length).toString('latin1').replace(/\0.*$/s, '').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error('Invalid tar header');
  return parseInt(text, 8);
}

function tarChecksumOk(block: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : block[i];
  return sum === tarNumber(block, 148, 8);
}

/** The `path` and `size` records of a pax extended header. */
function paxRecords(data: Buffer): { path?: string; size?: number } {
  const out: { path?: string; size?: number } = {};
  let p = 0;
  while (p < data.length) {
    const space = data.indexOf(0x20, p);
    if (space < 0) break;
    const length = Number(data.subarray(p, space).toString('latin1'));
    if (!Number.isSafeInteger(length) || length <= space - p + 1 || p + length > data.length) throw new Error('Invalid tar extended header');
    const record = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(space + 1, p + length - 1));
    const eq = record.indexOf('=');
    const key = record.slice(0, eq);
    const value = record.slice(eq + 1);
    if (key === 'path') out.path = value;
    if (key === 'size') {
      out.size = Number(value);
      if (!Number.isSafeInteger(out.size) || out.size < 0) throw new Error('Invalid tar extended header');
    }
    p += length;
  }
  return out;
}

/** Hands out exact byte counts from a stream of chunks. */
class ByteReader {
  private chunks: Buffer[] = [];
  private have = 0;
  private done = false;
  private readonly it: AsyncIterator<Buffer>;

  constructor(source: AsyncIterable<Buffer>) {
    this.it = source[Symbol.asyncIterator]();
  }

  private async fill(): Promise<boolean> {
    if (this.done) return false;
    const next = await this.it.next();
    if (next.done) {
      this.done = true;
      return false;
    }
    this.chunks.push(next.value);
    this.have += next.value.length;
    return true;
  }

  /** `length` bytes, or null at a clean end of the stream. */
  async take(length: number): Promise<Buffer | null> {
    while (this.have < length) {
      if (!(await this.fill())) {
        if (this.have === 0) return null;
        throw new Error('Archive is cut short');
      }
    }
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const out = all.subarray(0, length);
    const rest = all.subarray(length);
    this.chunks = rest.length ? [rest] : [];
    this.have = rest.length;
    return out;
  }

  /** Reads to the end of the stream, which may hold at most `limit` more bytes. */
  async drain(limit: number): Promise<void> {
    let seen = this.have;
    this.chunks = [];
    this.have = 0;
    while (await this.fill()) {
      seen += this.have;
      this.chunks = [];
      this.have = 0;
      if (seen > limit) throw new Error('Archive has too much data after its end');
    }
  }

  /** Passes `length` bytes to `sink` in pieces, without holding them all. */
  async pass(length: number, sink: (chunk: Buffer) => Promise<void>): Promise<void> {
    let left = length;
    while (left > 0) {
      if (!this.have && !(await this.fill())) throw new Error('Archive is cut short');
      const head = this.chunks[0];
      const piece = head.length <= left ? head : head.subarray(0, left);
      if (piece.length === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(piece.length);
      this.have -= piece.length;
      left -= piece.length;
      await sink(piece);
    }
  }
}

const MAX_TAR_META_BYTES = 1024 * 1024;

/**
 * Unpacks a gzip-compressed tar archive into `dest`, which must not exist. Plain files and folders
 * are created. Symbolic and hard links are counted and left out, so nothing can point outside the
 * folder. Devices, FIFOs and unknown entry kinds are refused.
 */
export async function unpackTarGz(archive: string, dest: string, opts: UnpackOptions): Promise<UnpackResult> {
  const handle = await open(archive, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size: fileSize } = await handle.stat();
    await checkSha256(handle, fileSize, opts.sha256, opts.signal);
    const target = await Target.create(dest, opts);
    let skippedLinks = 0;
    await pipeline(slice(handle, 0, fileSize), zlib.createGunzip(), async (source: AsyncIterable<Buffer>) => {
      skippedLinks = await readTar(new ByteReader(source), target, opts);
    }, { signal: opts.signal });
    return target.result(skippedLinks);
  } finally {
    await handle.close();
  }
}

async function readTar(reader: ByteReader, target: Target, opts: UnpackOptions): Promise<number> {
  let skippedLinks = 0;
  let longName: string | undefined;
  let pax: { path?: string; size?: number } = {};
  for (;;) {
    checkAbort(opts.signal);
    const block = await reader.take(BLOCK);
    if (!block) throw new Error('Archive is cut short');
    if (block.every((b) => b === 0)) break;
    if (!tarChecksumOk(block)) throw new Error('Invalid tar header');
    const type = String.fromCharCode(block[156] || 48);
    const meta = type === 'x' || type === 'g' || type === 'L' || type === 'K';
    const size = meta ? tarNumber(block, 124, 12) : pax.size ?? tarNumber(block, 124, 12);
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    if (meta) {
      if (size > MAX_TAR_META_BYTES) throw new Error('Tar extended header is too large');
      const data = (await reader.take(padded))!.subarray(0, size);
      if (type === 'x') pax = paxRecords(data);
      if (type === 'L') longName = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\0+$/, '');
      continue;
    }
    // Only the POSIX format has a name prefix; GNU tar ("ustar  ") keeps times in those bytes.
    const prefix = block.subarray(257, 263).toString('latin1') === 'ustar\0' ? tarString(block, 345, 155) : '';
    const name = pax.path ?? longName ?? (prefix ? `${prefix}/${tarString(block, 0, 100)}` : tarString(block, 0, 100));
    pax = {};
    longName = undefined;
    const parts = entryParts(name);
    if (type === '1' || type === '2') {
      skippedLinks++;
      target.skip(padded);
      await reader.pass(padded, async () => {});
      continue;
    }
    if (type !== '0' && type !== '5') throw new Error(`Tar entry is not a plain file or folder: ${name}`);
    if (opts.skip?.(parts.join('/'))) {
      target.skip(padded);
      await reader.pass(padded, async () => {});
      continue;
    }
    if (type === '5' || name.endsWith('/')) {
      if (size) throw new Error(`Tar folder entry has data: ${name}`);
      await target.dir(parts);
      continue;
    }
    const out = await target.file(parts, size, (tarNumber(block, 100, 8) & 0o111) !== 0);
    try {
      await reader.pass(size, async (chunk) => { await out.writeFile(chunk); });
    } finally {
      await out.close();
    }
    await reader.pass(padded - size, async () => {});
  }
  // The rest is padding; reading it lets the gzip stream check its own checksum.
  await reader.drain(MAX_TAR_META_BYTES);
  return skippedLinks;
}
