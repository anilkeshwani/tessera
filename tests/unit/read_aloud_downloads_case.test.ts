import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ModelDownloads } from '../../electron/readAloud/downloads';

// macOS volumes ignore case, so the bug only shows on a case-sensitive disk: record the path read.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, readFile: vi.fn(real.readFile) };
});

it('reads a mixed-case model file from the name it was written under', async () => {
  const body = Buffer.from('model bytes\n'.repeat(100));
  const sha256 = createHash('sha256').update(body).digest('hex');
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Length': body.length }).end(body));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(path.join(tmpdir(), 'tessera-read-aloud-case-'));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/m`;
    const downloads = new ModelDownloads({ root, files: () => [{ name: 'Voices-EN.bin', url, bytes: body.length, sha256 }], allowHttpLoopback: true });
    await downloads.download('fake', () => {});
    expect(await fsp.readdir(downloads.dir('fake'))).toContain('Voices-EN.bin');
    expect(await downloads.read('fake', 'Voices-EN.bin')).toEqual(body);
    const reads = vi.mocked(fsp.readFile).mock.calls.map(([p]) => String(p)).filter((p) => /voices-en/i.test(p));
    expect(reads).toEqual([path.join(downloads.dir('fake'), 'Voices-EN.bin')]);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
