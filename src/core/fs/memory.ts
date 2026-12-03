import type { DirEntry, FileStat, VaultFS } from './VaultFS';
import { basename, dirname, isInside, normalizePath } from '../path';

type Node = { stat: FileStat; data?: Uint8Array };

const enc = new TextEncoder();
const dec = new TextDecoder();

/** In-memory vault used by tests, the demo vault and as a reference implementation. */
export class MemoryFS implements VaultFS {
  readonly kind = 'memory';
  private nodes = new Map<string, Node>();

  constructor(readonly name = 'Memory vault', files: Record<string, string> = {}) {
    for (const [p, text] of Object.entries(files)) this.put(normalizePath(p), enc.encode(text));
  }

  private put(path: string, data: Uint8Array): FileStat {
    this.mkdirSync(dirname(path));
    const now = Date.now();
    const prev = this.nodes.get(path);
    const stat: FileStat = { type: 'file', size: data.byteLength, mtime: now, ctime: prev?.stat.ctime ?? now };
    this.nodes.set(path, { stat, data });
    return stat;
  }

  private mkdirSync(path: string): void {
    if (!path || this.nodes.has(path)) return;
    this.mkdirSync(dirname(path));
    const now = Date.now();
    this.nodes.set(path, { stat: { type: 'folder', size: 0, mtime: now, ctime: now } });
  }

  private hidden(path: string): boolean {
    return path.split('/').some((s) => s.startsWith('.'));
  }

  async listAll(): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    for (const [path, n] of this.nodes) if (!this.hidden(path)) out.push({ path, stat: n.stat });
    return out;
  }

  async list(folder: string): Promise<DirEntry[]> {
    const out: DirEntry[] = [];
    for (const [path, n] of this.nodes) if (dirname(path) === folder) out.push({ path, stat: n.stat });
    return out;
  }

  async stat(path: string): Promise<FileStat | null> {
    if (path === '') return { type: 'folder', size: 0, mtime: 0, ctime: 0 };
    return this.nodes.get(path)?.stat ?? null;
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const n = this.nodes.get(path);
    if (!n?.data) throw new Error(`ENOENT: ${path}`);
    return n.data;
  }

  async readText(path: string): Promise<string> {
    return dec.decode(await this.readBinary(path));
  }

  async readTextMany(paths: string[]): Promise<(string | null)[]> {
    return paths.map((p) => {
      const n = this.nodes.get(p);
      return n?.data ? dec.decode(n.data) : null;
    });
  }

  async writeText(path: string, data: string): Promise<FileStat> {
    return this.put(path, enc.encode(data));
  }

  async writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    return this.put(path, data);
  }

  async mkdir(path: string): Promise<void> {
    this.mkdirSync(path);
  }

  async rename(from: string, to: string): Promise<void> {
    if (!this.nodes.has(from)) throw new Error(`ENOENT: ${from}`);
    if (this.nodes.has(to)) throw new Error(`EEXIST: ${to}`);
    this.mkdirSync(dirname(to));
    for (const [path, n] of [...this.nodes]) {
      if (!isInside(path, from)) continue;
      this.nodes.delete(path);
      this.nodes.set(to + path.slice(from.length), n);
    }
  }

  async remove(path: string): Promise<void> {
    for (const p of [...this.nodes.keys()]) if (isInside(p, path)) this.nodes.delete(p);
  }

  async resourceUrl(path: string): Promise<string> {
    const data = await this.readBinary(path);
    return URL.createObjectURL(new Blob([data as BlobPart], { type: mimeOf(basename(path)) }));
  }
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', pdf: 'application/pdf', mp3: 'audio/mpeg',
  wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', mp4: 'video/mp4',
  webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg', md: 'text/markdown', json: 'application/json',
};

export function mimeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}
