import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDeclaredFile, ModelDownloads, type DownloadProgress } from '../../electron/readAloud/downloads';
import type { ModelFile } from '../../src/features/readAloud/engines/types';

const body = Buffer.from('a synthetic model file\n'.repeat(2000));
const sha256 = createHash('sha256').update(body).digest('hex');
const noop = () => {};

function sendModel(res: ServerResponse, range?: string) {
  const start = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
  if (start >= body.length || !Number.isInteger(start)) {
    res.writeHead(416, { 'Content-Range': `bytes */${body.length}` }).end();
    return;
  }
  const bytes = body.subarray(start);
  const headers: Record<string, string | number> = { 'Content-Length': bytes.length };
  if (range) headers['Content-Range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
  res.writeHead(range ? 206 : 200, headers).end(bytes);
}

describe('model downloads', () => {
  let root: string;
  let base: string;
  let server: ReturnType<typeof createServer>;
  let requests: { route: string; range?: string; agent?: string; auth?: string; cookie?: string }[];

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'tessera-read-aloud-'));
    requests = [];
    server = createServer((req, res) => {
      const route = req.url ?? '';
      const { range, authorization: auth, cookie, 'user-agent': agent } = req.headers;
      requests.push({ route, range, agent, auth, cookie });
      switch (route) {
        case '/normal':
          sendModel(res);
          break;
        case '/range':
          sendModel(res, range);
          break;
        case '/chunks':
          if (range) sendModel(res, range);
          else {
            res.write(body.subarray(0, 1024));
            setImmediate(() => res.write(body.subarray(1024, 2048)));
          }
          break;
        case '/redirect':
          res.writeHead(302, { Location: '/moved', 'Set-Cookie': 'model=private' }).end();
          break;
        case '/moved':
          res.writeHead(308, { Location: '/normal' }).end();
          break;
        case '/elsewhere':
          // The same server under its other name is another origin.
          res.writeHead(302, { Location: `${base.replace('127.0.0.1', 'localhost')}/normal` }).end();
          break;
        case '/unsafe':
          res.writeHead(307, { Location: 'http://example.com/normal' }).end();
          break;
        case '/loop':
          res.writeHead(301, { Location: '/loop' }).end();
          break;
        case '/long':
          res.write(body);
          res.end('extra');
          break;
        case '/bad-length':
          res.writeHead(200, { 'Content-Length': body.length + 5 }).end();
          break;
        case '/bad-range':
          res.writeHead(206, {
            'Content-Range': `bytes 10-${body.length - 1}/${body.length}`,
            'Content-Length': body.length - 10,
          }).end(body.subarray(10));
          break;
        case '/reject-range':
          if (range) res.writeHead(416).end();
          else sendModel(res);
          break;
        default:
          res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    if (server?.listening) {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  function declared(route = '/normal', overrides: Partial<ModelFile> = {}): ModelFile {
    return { name: 'model.bin', url: base + route, bytes: body.length, sha256, ...overrides };
  }

  function manager(files = [declared()], maxRedirects?: number) {
    return new ModelDownloads({ root, files: (id) => id === 'fake' ? files : undefined, allowHttpLoopback: true, maxRedirects });
  }

  async function seedPart(downloads: ModelDownloads, size: number) {
    const dir = downloads.dir('fake');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'model.bin.part'), body.subarray(0, size));
  }

  it('downloads a declared model, records verification and reports status and progress', async () => {
    const downloads = manager();
    expect(await downloads.installed()).toEqual([]);
    expect(await downloads.status('fake')).toEqual({
      engineId: 'fake', complete: false, totalBytes: body.length, presentBytes: 0,
      files: [{ name: 'model.bin', bytes: body.length, present: false, partialBytes: 0 }],
    });
    const progress: DownloadProgress[] = [];
    const pending = downloads.download('fake', (p) => progress.push(p));
    expect(downloads.download('fake', noop)).toBe(pending);
    await pending;
    const dir = downloads.dir('fake');
    expect(await readFile(path.join(dir, 'model.bin'))).toEqual(body);
    expect(JSON.parse(await readFile(path.join(dir, 'verified.json'), 'utf8'))).toEqual({
      'model.bin': { bytes: body.length, sha256 },
    });
    expect(progress.at(-1)).toEqual({
      engineId: 'fake', file: 'model.bin', received: body.length, total: body.length,
      overallReceived: body.length, overallTotal: body.length,
    });
    expect(await downloads.status('fake')).toMatchObject({ complete: true, presentBytes: body.length });
    await downloads.download('fake', noop);
    expect(requests).toEqual([{ route: '/normal', agent: 'Tessera' }]);
    expect(await downloads.installed()).toEqual(['fake']);
    expect(await downloads.read('fake', 'model.bin')).toEqual(body);
    await expect(downloads.read('fake', '../verified.json')).rejects.toThrow('Not a declared model file');
    await expect(downloads.read('fake', 'verified.json')).rejects.toThrow('Not a declared model file');
    await downloads.remove('fake');
    await expect(downloads.read('fake', 'model.bin')).rejects.toThrow('not downloaded');
    expect(await downloads.installed()).toEqual([]);
    expect((await downloads.status('fake')).complete).toBe(false);
  });

  it('hashes an existing partial file before appending the requested range', async () => {
    const downloads = manager([declared('/range')]);
    await seedPart(downloads, 1000);
    expect(await downloads.installed()).toEqual(['fake']);
    expect((await downloads.status('fake')).files[0].partialBytes).toBe(1000);
    await downloads.download('fake', noop);
    expect(requests[0].range).toBe('bytes=1000-');
    expect(await readFile(path.join(downloads.dir('fake'), 'model.bin'))).toEqual(body);
  });

  it('resumes an empty partial file from byte zero', async () => {
    const downloads = manager([declared('/range')]);
    await seedPart(downloads, 0);
    await downloads.download('fake', noop);
    expect(requests.map(({ range }) => range)).toEqual(['bytes=0-']);
    expect((await downloads.status('fake')).complete).toBe(true);
  });

  it('leaves a part on abort and resumes it on the second request', async () => {
    const downloads = manager([declared('/chunks')]);
    const abort = new AbortController();
    await expect(downloads.download('fake', (p) => {
      if (p.received < body.length) abort.abort(new Error('caller reason'));
    }, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const partial = (await downloads.status('fake')).files[0].partialBytes;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(body.length);
    await downloads.download('fake', noop);
    expect(requests.map(({ range }) => range)).toEqual([undefined, `bytes=${partial}-`]);
    expect((await downloads.status('fake')).complete).toBe(true);
    const final = await readFile(path.join(downloads.dir('fake'), 'model.bin'));
    expect(createHash('sha256').update(final).digest('hex')).toBe(sha256);
  });

  it('truncates a partial file when the server ignores Range', async () => {
    const downloads = manager();
    await seedPart(downloads, 512);
    await writeFile(path.join(downloads.dir('fake'), 'model.bin.part'), Buffer.alloc(512, 255));
    await downloads.download('fake', noop);
    expect(requests[0].range).toBe('bytes=512-');
    expect(await readFile(path.join(downloads.dir('fake'), 'model.bin'))).toEqual(body);
  });

  it('verifies a complete partial file on HTTP 416', async () => {
    const downloads = manager([declared('/range')]);
    await seedPart(downloads, body.length);
    await downloads.download('fake', noop);
    expect(requests.map(({ range }) => range)).toEqual([`bytes=${body.length}-`]);
    expect((await downloads.status('fake')).complete).toBe(true);
  });

  it('retries without Range once when HTTP 416 rejects an incomplete part', async () => {
    const downloads = manager([declared('/reject-range')]);
    await seedPart(downloads, 512);
    await downloads.download('fake', noop);
    expect(requests.map(({ range }) => range)).toEqual(['bytes=512-', undefined]);
    expect((await downloads.status('fake')).complete).toBe(true);
  });

  it('preserves a partial file when the range start is wrong', async () => {
    const downloads = manager([declared('/bad-range')]);
    await seedPart(downloads, 512);
    await expect(downloads.download('fake', noop)).rejects.toThrow('Invalid Content-Range');
    expect((await downloads.status('fake')).files[0].partialBytes).toBe(512);
  });

  it('follows redirects with no cookies or credentials', async () => {
    const downloads = manager([declared('/redirect')]);
    await downloads.download('fake', noop);
    expect(requests).toEqual(['/redirect', '/moved', '/normal'].map((route) => ({ route, agent: 'Tessera' })));
  });

  it('sends the authorization of a file to its own origin and never to a redirect elsewhere', async () => {
    const asked: string[] = [];
    const authorize = async (id: string, url: URL) => {
      asked.push(`${id} ${url.pathname}`);
      return 'Bearer synthetic';
    };
    const files = [declared('/redirect'), declared('/elsewhere', { name: 'other.bin' })];
    await new ModelDownloads({ root, files: () => files, allowHttpLoopback: true, authorize }).download('fake', noop);
    expect(asked).toEqual(['fake /redirect', 'fake /elsewhere']);
    expect(requests.map((r) => [r.route, r.auth])).toEqual([
      ['/redirect', 'Bearer synthetic'], ['/moved', 'Bearer synthetic'], ['/normal', 'Bearer synthetic'],
      ['/elsewhere', 'Bearer synthetic'], ['/normal', undefined],
    ]);
  });

  it('refuses a non-loopback HTTP redirect', async () => {
    await expect(manager([declared('/unsafe')]).download('fake', noop)).rejects.toThrow('HTTPS');
    expect(requests.map(({ route }) => route)).toEqual(['/unsafe']);
  });

  it('stops following redirects after the configured limit', async () => {
    await expect(manager([declared('/loop')], 2).download('fake', noop)).rejects.toThrow('Too many model download redirects');
    expect(requests).toHaveLength(3);
  });

  it.each([
    ['/long', 'Body exceeds declared size'],
    ['/bad-length', 'Invalid Content-Length'],
    ['/missing', 'HTTP 404'],
  ])('leaves an empty model directory when %s fails', async (route, error) => {
    const downloads = manager([declared(route)]);
    await expect(downloads.download('fake', noop)).rejects.toThrow(error);
    expect(await readdir(downloads.dir('fake'))).toEqual([]);
  });

  it('deletes a part on checksum mismatch', async () => {
    const downloads = manager([declared('/normal', { sha256: '0'.repeat(64) })]);
    await expect(downloads.download('fake', noop)).rejects.toThrow('checksum mismatch for model.bin');
    expect(await readdir(downloads.dir('fake'))).toEqual([]);
  });

  it('validates every declaration before making any request', async () => {
    const downloads = manager([declared(), declared('/range', { name: '../other.bin' })]);
    await expect(downloads.download('fake', noop)).rejects.toThrow('Invalid model file name');
    expect(requests).toEqual([]);
  });

  it('takes an engine id and rejects unknown ids and paths before making any request', async () => {
    const downloads = manager();
    await expect(downloads.download('unknown', noop)).rejects.toThrow('Unknown engine id');
    await expect(downloads.download(base + '/normal', noop)).rejects.toThrow('Invalid engine id');
    await expect(downloads.remove('../fake')).rejects.toThrow('Invalid engine id');
    expect(requests).toEqual([]);
    await downloads.download('fake', noop);
    expect(requests.map(({ route }) => route)).toEqual(['/normal']);
  });
  describe('nested file names', () => {
    const nested = () => declared('/range', { name: 'sub/deeper/model.bin' });

    it('downloads, verifies, reads, lists and removes a nested file', async () => {
      const downloads = manager([nested()]);
      await downloads.download('fake', noop);
      const dir = downloads.dir('fake');
      expect(await readFile(path.join(dir, 'sub', 'deeper', 'model.bin'))).toEqual(body);
      expect(JSON.parse(await readFile(path.join(dir, 'verified.json'), 'utf8'))).toEqual({
        'sub/deeper/model.bin': { bytes: body.length, sha256 },
      });
      expect(await downloads.status('fake')).toMatchObject({ complete: true, presentBytes: body.length });
      expect(await downloads.read('fake', 'sub/deeper/model.bin')).toEqual(body);
      expect(await downloads.installed()).toEqual(['fake']);
      await downloads.remove('fake');
      expect(await downloads.installed()).toEqual([]);
      await expect(readdir(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('resumes a nested partial file', async () => {
      const downloads = manager([nested()]);
      const folder = path.join(downloads.dir('fake'), 'sub', 'deeper');
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'model.bin.part'), body.subarray(0, 700));
      expect((await downloads.status('fake')).files[0].partialBytes).toBe(700);
      await downloads.download('fake', noop);
      expect(requests.map(({ range }) => range)).toEqual(['bytes=700-']);
      expect(await readFile(path.join(folder, 'model.bin'))).toEqual(body);
    });

    it('refuses a folder on the way that is a link and writes nothing outside the engine folder', async () => {
      const downloads = manager([nested()]);
      const outside = await mkdtemp(path.join(tmpdir(), 'tessera-read-aloud-outside-'));
      try {
        await mkdir(downloads.dir('fake'), { recursive: true });
        await symlink(outside, path.join(downloads.dir('fake'), 'sub'));
        await expect(downloads.download('fake', noop)).rejects.toThrow('Invalid model directory');
        expect(requests).toEqual([]);
        expect(await readdir(outside)).toEqual([]);
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it('refuses a folder on the way that is a file', async () => {
      const downloads = manager([nested()]);
      await mkdir(downloads.dir('fake'), { recursive: true });
      await writeFile(path.join(downloads.dir('fake'), 'sub'), 'x');
      await expect(downloads.download('fake', noop)).rejects.toThrow('Invalid model directory');
      expect(requests).toEqual([]);
    });

    it('refuses a name that is also a folder of another name before any request', async () => {
      const downloads = manager([declared('/normal', { name: 'a' }), declared('/range', { name: 'a/b.bin' })]);
      await expect(downloads.download('fake', noop)).rejects.toThrow('Conflicting model file name');
      expect(requests).toEqual([]);
    });
  });
});

describe('checkDeclaredFile', () => {
  const valid = { name: 'model.bin', url: 'https://example.com/model.bin', bytes: 42, sha256 };

  it('accepts HTTPS and permits HTTP only for opted-in loopback hosts', () => {
    expect(checkDeclaredFile(valid)).toBeNull();
    for (const host of ['localhost', '127.0.0.1']) {
      const file = { ...valid, url: `http://${host}/model.bin` };
      expect(checkDeclaredFile(file, true)).toBeNull();
      expect(checkDeclaredFile(file)).not.toBeNull();
    }
  });

  it.each(['../model.bin', 'sub\\model.bin', '.hidden', 'verified.json', 'model.bin\n', 'sub//model.bin', 'sub/../model.bin', '/abs.bin', 'sub/.hidden', 'a/b/c/d/e/f/g/h/i.bin', 'sub/'])('rejects name %j', (name) => {
    expect(checkDeclaredFile({ ...valid, name })).not.toBeNull();
  });

  it('accepts nested names of up to eight parts', () => {
    expect(checkDeclaredFile({ ...valid, name: 'sub/model.bin' })).toBeNull();
    expect(checkDeclaredFile({ ...valid, name: 'a/b/c/d/e/f/g/h.bin' })).toBeNull();
  });

  it.each([
    { url: 'http://example.com/model.bin' },
    { url: 'https://user:pass@example.com/model.bin' },
    { url: 'file:///model.bin' },
    { sha256: sha256.toUpperCase() },
    { sha256: 'abc' },
    { bytes: 0 },
    { bytes: 1.5 },
  ])('rejects declaration override %j', (overrides) => {
    expect(checkDeclaredFile({ ...valid, ...overrides }, true)).not.toBeNull();
  });
});
