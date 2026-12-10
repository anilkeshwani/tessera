import zlib from 'node:zlib';

/** Small zip and tar.gz archives built in memory, including malformed ones no archiver would write. */

export interface ZipItem {
  name: string;
  data?: Buffer | string;
  /** Unix mode with file type bits, as an archiver on Unix records it. */
  mode?: number;
  store?: boolean;
  /** Overrides, to build archives that lie. */
  localName?: string;
  declaredSize?: number;
  crc?: number;
  /** General purpose flags; by default the UTF-8 flag for a name that is not ASCII, as archivers set it. */
  flags?: number;
}

export function makeZip(items: ZipItem[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const data = Buffer.from(item.data ?? '');
    const packed = item.store ? data : zlib.deflateRawSync(data);
    const name = Buffer.from(item.name);
    const localName = Buffer.from(item.localName ?? item.name);
    const crc = item.crc ?? zlib.crc32(data);
    const size = item.declaredSize ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    // eslint-disable-next-line no-control-regex
    const flags = item.flags ?? (/[^\u0000-\u007f]/.test(item.name) ? 0x800 : 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(item.store ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(item.store ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((item.mode ?? (item.name.endsWith('/') ? 0o040755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, localName, packed);
    centrals.push(central, name);
    offset += 30 + localName.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export interface TarItem {
  name: string;
  data?: Buffer | string;
  /** '0' file, '5' folder, '2' symbolic link, '1' hard link, '3' character device, 'x' pax header. */
  type?: string;
  link?: string;
  mode?: number;
  /** The format mark at byte 257; POSIX `ustar\0` by default, GNU tar writes `ustar  \0`. */
  magic?: string;
  /** Raw bytes for the header's last field (the POSIX name prefix, GNU's times). */
  tail?: string;
}

export function makeTarGz(items: TarItem[]): Buffer {
  const blocks: Buffer[] = [];
  for (const item of items) {
    const data = Buffer.from(item.data ?? '');
    const header = Buffer.alloc(512);
    header.write(item.name, 0, 100);
    header.write((item.mode ?? 0o644).toString(8).padStart(7, '0'), 100);
    header.write('0000000', 108);
    header.write('0000000', 116);
    header.write(data.length.toString(8).padStart(11, '0'), 124);
    header.write('00000000000', 136);
    header.write('        ', 148);
    header.write(item.type ?? '0', 156);
    if (item.link) header.write(item.link, 157, 100);
    header.write(item.magic ?? 'ustar\0' + '00', 257);
    if (item.tail) header.write(item.tail, 345, 155);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/** A pax record, `<length> <key>=<value>\n`, where the length counts itself. */
export function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length) length = String(length).length + body.length;
  return `${length}${body}`;
}
