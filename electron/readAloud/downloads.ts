import { createHash, randomUUID, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ModelFile } from '../../src/features/readAloud/engines/types';

export interface DownloadProgress {
  engineId: string;
  file: string;
  received: number;
  total: number;
  overallReceived: number;
  overallTotal: number;
}

export interface FileStatus {
  name: string;
  bytes: number;
  present: boolean;
  partialBytes: number;
}

export interface EngineFilesStatus {
  engineId: string;
  files: FileStatus[];
  complete: boolean;
  totalBytes: number;
  presentBytes: number;
}

const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** One part of a file name. A name is up to eight parts joined by `/`: a file, or a file in folders. */
const NAME_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const MAX_NAME = 240;
const SHA256 = /^[a-f0-9]{64}$/;
const MANIFEST = 'verified.json';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Verified = Record<string, { sha256: string; bytes: number }>;

function checkedUrl(value: string, allowHttpLoopback?: boolean, base?: URL): URL {
  const url = new URL(value, base);
  const loopback = allowHttpLoopback && url.protocol === 'http:'
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (url.protocol !== 'https:' && !loopback) throw new Error('Model URL must use HTTPS');
  if (url.username || url.password) throw new Error('Model URL must not contain credentials');
  return url;
}

/** How a name compares on a case-insensitive disk; for clash checks only, never as a path. */
function nameKey(name: string): string {
  const lower = name.toLowerCase();
  return process.platform === 'win32' ? lower.replace(/\.+$/, '') : lower;
}

function validName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > MAX_NAME) return false;
  const parts = name.split('/');
  return parts.length <= 8 && parts.every((part) => NAME_PART.test(part));
}

export function checkDeclaredFile(f: ModelFile, allowHttpLoopback?: boolean): string | null {
  if (!validName(f.name) || nameKey(f.name) === MANIFEST) return 'Invalid model file name';
  if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) return 'Invalid model SHA-256';
  if (!Number.isSafeInteger(f.bytes) || f.bytes <= 0) return 'Invalid model byte count';
  try {
    checkedUrl(f.url, allowHttpLoopback);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** A server refused a file; the status decides what the user is told. */
export class DownloadHttpError extends Error {
  constructor(readonly status: number, readonly file: ModelFile) {
    super(`HTTP ${status} downloading ${file.name}`);
  }
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

async function entry(file: string) {
  try {
    return await lstat(file);
  } catch (err) {
    if (!isMissing(err)) throw err;
    return undefined;
  }
}

/**
 * The path of a declared file inside the engine folder. A folder on the way that is a link or a
 * file is refused, so a nested name can never read or write outside the engine folder. With
 * `create` the folders are made; without it a missing folder gives null.
 */
async function nestedPath(dir: string, name: string, create: boolean): Promise<string | null> {
  const parts = name.split('/');
  let current = dir;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let stat = await entry(current);
    if (!stat && create) {
      await mkdir(current).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      stat = await entry(current);
    }
    if (!stat) return null;
    if (!stat.isDirectory()) throw new Error('Invalid model directory');
  }
  return path.join(current, parts[parts.length - 1]);
}

async function readVerified(dir: string): Promise<Verified> {
  try {
    const handle = await open(path.join(dir, MANIFEST), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const raw: unknown = JSON.parse(await handle.readFile('utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return Object.assign(Object.create(null), raw);
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (!(err instanceof SyntaxError) && !isMissing(err)) throw err;
  }
  return Object.create(null);
}

async function writeVerified(dir: string, verified: Verified): Promise<void> {
  const temp = path.join(dir, `.${MANIFEST}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(verified), { flag: 'wx', mode: 0o600 });
    await rename(temp, path.join(dir, MANIFEST));
  } finally {
    await rm(temp, { force: true });
  }
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('Model download aborted');
    error.name = 'AbortError';
    throw error;
  }
}

function request(url: URL, offset: number | undefined, signal?: AbortSignal, authorization?: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'User-Agent': 'Tessera' };
    if (authorization) headers.Authorization = authorization;
    if (offset !== undefined) headers.Range = `bytes=${offset}-`;
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.get(url, { headers, signal, agent: false }, (response) => {
      // The response can fail before the file is open. The iterator still sees the stream error.
      response.on('error', reject);
      resolve(response);
    });
    req.on('error', reject);
  });
}

async function hashPart(file: string, hash: Hash, signal?: AbortSignal): Promise<void> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) {
      hash.update(chunk);
    }
  } finally {
    await handle.close();
  }
}

export class ModelDownloads {
  private readonly root: string;
  private readonly downloads = new Map<string, Promise<void>>();
  private readonly removals = new Map<string, Promise<void>>();

  constructor(private readonly opts: {
    root: string;
    files: (engineId: string) => ModelFile[] | undefined;
    allowHttpLoopback?: boolean;
    maxRedirects?: number;
    /** The `Authorization` header for a file that needs the user's account. It goes to the file's own origin only, never to a redirect elsewhere. */
    authorize?: (engineId: string, url: URL) => Promise<string | undefined>;
  }) {
    this.root = path.resolve(opts.root);
  }

  dir(engineId: string): string {
    if (typeof engineId !== 'string' || !ENGINE_ID.test(engineId)) throw new Error('Invalid engine id');
    if (!this.opts.files(engineId)) throw new Error(`Unknown engine id: ${engineId}`);
    return path.join(this.root, engineId);
  }

  async status(engineId: string): Promise<EngineFilesStatus> {
    const dir = this.dir(engineId);
    const files = this.declaredFiles(engineId);
    await this.checkDirectory(dir);
    return this.fileStatus(engineId, dir, files, await readVerified(dir));
  }

  /** Where one declared, verified model file lies, so it can be streamed to an engine that runs in the renderer. */
  async locate(engineId: string, name: string): Promise<{ path: string; bytes: number }> {
    const status = await this.status(engineId);
    const file = status.files.find((f) => f.name === name);
    if (!file) throw new Error('Not a declared model file');
    if (!file.present) throw new Error('The model file is not downloaded');
    const full = await nestedPath(this.dir(engineId), file.name, false);
    if (!full) throw new Error('The model file is not downloaded');
    return { path: full, bytes: file.bytes };
  }

  /** Reads one declared, verified model file into memory. */
  async read(engineId: string, name: string): Promise<Buffer> {
    return readFile((await this.locate(engineId, name)).path);
  }

  download(engineId: string, onProgress: (p: DownloadProgress) => void, signal?: AbortSignal): Promise<void> {
    const active = this.downloads.get(engineId);
    if (active) return active;
    const pending = this.runDownload(engineId, onProgress, signal).finally(() => this.downloads.delete(engineId));
    this.downloads.set(engineId, pending);
    return pending;
  }

  remove(engineId: string): Promise<void> {
    const existing = this.removals.get(engineId);
    if (existing) return existing;
    const active = this.downloads.get(engineId);
    const pending = (async () => {
      const dir = path.resolve(this.dir(engineId));
      const prefix = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
      if (!dir.startsWith(prefix) || dir === this.root) throw new Error('Engine folder is outside the model root');
      await active?.catch(() => {});
      await rm(dir, { recursive: true, force: true });
    })().finally(() => this.removals.delete(engineId));
    this.removals.set(engineId, pending);
    return pending;
  }

  async installed(): Promise<string[]> {
    try {
      const engines = await readdir(this.root, { withFileTypes: true });
      const installed = await Promise.all(engines.filter((e) => e.isDirectory() && ENGINE_ID.test(e.name)).map(async (e) => {
        try {
          const files = await readdir(path.join(this.root, e.name), { withFileTypes: true, recursive: true });
          const top = path.join(this.root, e.name);
          return files.some((f) => f.isFile() && !(f.parentPath === top && nameKey(f.name) === MANIFEST)) ? e.name : null;
        } catch (err) {
          if (!isMissing(err)) throw err;
          return null;
        }
      }));
      return installed.filter((id): id is string => id !== null).sort();
    } catch (err) {
      if (!isMissing(err)) throw err;
      return [];
    }
  }

  private declaredFiles(engineId: string): ModelFile[] {
    const declared = this.opts.files(engineId);
    if (!declared) throw new Error(`Unknown engine id: ${engineId}`);
    const names = new Set<string>([MANIFEST]);
    const files = declared.map((f) => {
      const problem = checkDeclaredFile(f, this.opts.allowHttpLoopback);
      if (problem) throw new Error(problem);
      for (const name of [nameKey(f.name), nameKey(f.name + '.part')]) {
        if (names.has(name)) throw new Error(`Conflicting model file name: ${f.name}`);
        names.add(name);
      }
      return { ...f };
    });
    // A name may not also be a folder of another name.
    for (const f of files) {
      const parts = f.name.split('/');
      for (let i = 1; i < parts.length; i++) {
        if (names.has(nameKey(parts.slice(0, i).join('/')))) throw new Error(`Conflicting model file name: ${f.name}`);
      }
    }
    return files;
  }

  private async checkDirectory(dir: string): Promise<void> {
    const stat = await entry(dir);
    if (stat && !stat.isDirectory()) throw new Error('Invalid model directory');
  }

  private async fileStatus(engineId: string, dir: string, declared: ModelFile[], verified: Verified): Promise<EngineFilesStatus> {
    const files = await Promise.all(declared.map(async ({ name, bytes, sha256 }) => {
      const file = await nestedPath(dir, name, false);
      const [final, part] = file ? await Promise.all([entry(file), entry(file + '.part')]) : [undefined, undefined];
      const record = Object.hasOwn(verified, name) ? verified[name] : undefined;
      return {
        name, bytes,
        present: final?.isFile() === true && final.size === bytes && record?.sha256 === sha256,
        partialBytes: part?.isFile() ? part.size : 0,
      };
    }));
    return {
      engineId, files,
      complete: files.every((f) => f.present),
      totalBytes: files.reduce((sum, f) => sum + f.bytes, 0),
      presentBytes: files.reduce((sum, f) => sum + (f.present ? f.bytes : 0), 0),
    };
  }

  private async runDownload(engineId: string, onProgress: (p: DownloadProgress) => void, signal?: AbortSignal): Promise<void> {
    try {
      const dir = this.dir(engineId);
      const declared = this.declaredFiles(engineId);
      await this.removals.get(engineId);
      checkAbort(signal);
      await this.checkDirectory(dir);
      const verified = await readVerified(dir);
      const status = await this.fileStatus(engineId, dir, declared, verified);
      if (status.complete) return;
      await mkdir(dir, { recursive: true });

      const received = status.files.map((f) => f.present ? f.bytes : Math.min(f.partialBytes, f.bytes));
      let overallReceived = received.reduce((sum, bytes) => sum + bytes, 0);
      for (const [index, file] of declared.entries()) {
        checkAbort(signal);
        if (status.files[index].present) continue;
        const report = (bytes: number) => {
          overallReceived += bytes - received[index];
          received[index] = bytes;
          onProgress({
            engineId, file: file.name, received: bytes, total: file.bytes,
            overallReceived, overallTotal: status.totalBytes,
          });
        };
        await this.downloadFile(engineId, dir, file, report, signal);
        verified[file.name] = { sha256: file.sha256, bytes: file.bytes };
        await writeVerified(dir, verified);
        report(file.bytes);
      }
    } catch (err) {
      checkAbort(signal);
      throw err;
    }
  }

  private async response(engineId: string, file: ModelFile, offset: number | undefined, signal?: AbortSignal): Promise<IncomingMessage> {
    const allowLoopback = this.opts.allowHttpLoopback;
    let url = checkedUrl(file.url, allowLoopback);
    const { origin } = url;
    const authorization = await this.opts.authorize?.(engineId, url);
    for (let hops = 0; ; hops++) {
      checkAbort(signal);
      const response = await request(url, offset, signal, url.origin === origin ? authorization : undefined);
      if (!REDIRECTS.has(response.statusCode ?? 0)) return response;
      response.destroy();
      const location = response.headers.location;
      if (!location) throw new Error('Model redirect is missing Location');
      if (hops >= (this.opts.maxRedirects ?? 5)) throw new Error('Too many model download redirects');
      url = checkedUrl(location, allowLoopback, url);
    }
  }

  private async downloadFile(engineId: string, dir: string, file: ModelFile, report: (bytes: number) => void, signal?: AbortSignal): Promise<void> {
    const final = (await nestedPath(dir, file.name, true))!;
    const part = final + '.part';
    const stat = await entry(part);
    if (stat && !stat.isFile()) throw new Error(`Invalid partial file for ${file.name}`);
    let offset = stat?.size;
    if (offset !== undefined && offset > file.bytes) {
      await rm(part);
      offset = undefined;
    }

    let hash = createHash('sha256');
    if (offset) await hashPart(part, hash, signal);
    let response = await this.response(engineId, file, offset, signal);
    if (response.statusCode === 416 && offset !== undefined && offset !== file.bytes) {
      response.destroy();
      await rm(part);
      offset = undefined;
      hash = createHash('sha256');
      response = await this.response(engineId, file, offset, signal);
    }

    if (response.statusCode === 416 && offset === file.bytes) {
      response.destroy();
    } else {
      if (response.statusCode === 200) {
        offset = undefined;
        hash = createHash('sha256');
      }
      try {
        await this.writeBody(response, file, part, offset, hash, report, signal);
      } finally {
        response.destroy();
      }
    }

    checkAbort(signal);
    if (hash.digest('hex') !== file.sha256) {
      await rm(part);
      throw new Error(`checksum mismatch for ${file.name}`);
    }
    await rename(part, final);
  }

  private async writeBody(
    response: IncomingMessage, file: ModelFile, part: string, offset: number | undefined, hash: Hash,
    report: (bytes: number) => void, signal?: AbortSignal,
  ): Promise<void> {
    if (response.statusCode === 206) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers['content-range'] ?? '');
      if (offset === undefined || !range || Number(range[1]) !== offset || Number(range[2]) !== file.bytes - 1 || Number(range[3]) !== file.bytes) {
        throw new Error(`Invalid Content-Range for ${file.name}`);
      }
    } else if (response.statusCode !== 200) {
      throw new DownloadHttpError(response.statusCode ?? 0, file);
    }
    const length = response.headers['content-length'];
    if (length !== undefined && Number(length) !== file.bytes - (offset ?? 0)) {
      throw new Error(`Invalid Content-Length for ${file.name}`);
    }

    checkAbort(signal);
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW
      | (offset === undefined ? constants.O_TRUNC : constants.O_APPEND);
    const handle = await open(part, flags, 0o600);
    let received = offset ?? 0;
    let lastReport = -Infinity;
    let overflow = false;
    try {
      for await (const chunk of response as AsyncIterable<Buffer>) {
        checkAbort(signal);
        if (received + chunk.length > file.bytes) {
          overflow = true;
          response.destroy();
          throw new Error(`Body exceeds declared size for ${file.name}`);
        }
        await handle.writeFile(chunk, { signal });
        hash.update(chunk);
        received += chunk.length;
        const now = performance.now();
        if (received < file.bytes && now - lastReport >= 100) {
          lastReport = now;
          report(received);
        }
      }
      if (received !== file.bytes) throw new Error(`Incomplete download for ${file.name}`);
    } finally {
      await handle.close();
      if (overflow) await rm(part, { force: true });
    }
  }
}
