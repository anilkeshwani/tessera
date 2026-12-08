import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FsEvent } from '../../src/core/fs/VaultFS';
import type { RemoteConnection } from '../../electron/remote/connection';
import { buildServerBundle, connect, makeHome, sleep, tempDir, until, type Home } from './remote_testkit';
import { NFC_NAME, NFD_NAME, normalizationSensitive } from './remote_unicode_testkit';

const distinct = normalizationSensitive();
const suite = distinct ? describe : describe.skip;
if (!distinct) console.info('remote_unicode_loopback: skipped, this file system treats NFC and NFD names as one');

const open: RemoteConnection[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});
beforeAll(async () => {
  if (distinct) await buildServerBundle();
});

async function vaultConn(prepare: (vault: string) => void, extra: Parameters<typeof connect>[2] = {}): Promise<{ c: RemoteConnection; vault: string; home: Home }> {
  const home = makeHome();
  const vault = tempDir('tessera-vault-');
  prepare(vault);
  const c = await connect(vault, home, extra);
  open.push(c);
  return { c, vault, home };
}

suite('remote server with NFD-named files', () => {
  it('lists the file once under its NFC path and serves every operation through it', async () => {
    const { c, vault } = await vaultConn((v) => fs.writeFileSync(path.join(v, NFD_NAME), 'one'));
    expect((await c.listAll()).map((e) => e.path)).toEqual([NFC_NAME]);
    expect((await c.list('')).map((e) => e.path)).toEqual([NFC_NAME]);
    const r = await c.readText(NFC_NAME);
    expect(r.text).toBe('one');
    expect(await c.stat(NFC_NAME)).toEqual(r.stat);
    const w = await c.write(NFC_NAME, 'two', { ifMatch: { mtime: r.stat.mtime, size: r.stat.size } });
    expect(w.stat.size).toBe(3);
    expect(fs.readdirSync(vault)).toEqual([NFD_NAME]);
    await expect(c.write(NFC_NAME, 'three', { ifMatch: { mtime: 1, size: 1, hash: crypto.createHash('sha256').update('nothing').digest('hex') } })).rejects.toMatchObject({ code: 'ECONFLICT' });
    await c.rename(NFC_NAME, 'résumé.md');
    expect(fs.readdirSync(vault)).toEqual(['résumé.md']);
    await c.remove('résumé.md');
    expect(fs.readdirSync(vault)).toEqual([]);
  });

  it('removes an NFD file through its NFC path', async () => {
    const { c, vault } = await vaultConn((v) => fs.writeFileSync(path.join(v, NFD_NAME), 'x'));
    await c.remove(NFC_NAME);
    expect(fs.readdirSync(vault)).toEqual([]);
    expect(await c.stat(NFC_NAME)).toBeNull();
  });

  it.each(['folders', 'recursive'] as const)('reports a modify with the NFC path once and no churn on rescans (%s watch)', async (strategy) => {
    const { c, vault } = await vaultConn((v) => fs.writeFileSync(path.join(v, NFD_NAME), 'one'), { session: { reconcileMs: 200, watchStrategy: strategy } });
    const events: FsEvent[] = [];
    c.onFsEvents((evs) => events.push(...evs));
    await c.rescan();
    await sleep(300);
    expect(events).toEqual([]);
    fs.writeFileSync(path.join(vault, NFD_NAME), 'changed content');
    await until(() => events.some((e) => e.type === 'modify' && e.path === NFC_NAME), 5000, 'modify event');
    await c.rescan();
    await sleep(500);
    await c.rescan();
    expect(events.map((e) => `${e.type}:${e.path}`)).toEqual([`modify:${NFC_NAME}`]);
  });

  it('reports a folder with NFD files created later under NFC paths', async () => {
    const { c, vault } = await vaultConn(() => {}, { session: { reconcileMs: 200, watchStrategy: 'folders' } });
    const dirNfd = 'déjà'.normalize('NFD');
    const events: FsEvent[] = [];
    c.onFsEvents((evs) => events.push(...evs));
    // The folder must appear after the server's first listing, or no create event is due.
    await until(async () => (await c.serverInfo()).watch.state !== 'off', 5000, 'watch start');
    fs.mkdirSync(path.join(vault, dirNfd));
    fs.writeFileSync(path.join(vault, dirNfd, NFD_NAME), 'a');
    await until(() => events.some((e) => e.path === `déjà/${NFC_NAME}`), 5000, 'create under NFD folder');
    fs.writeFileSync(path.join(vault, dirNfd, NFD_NAME), 'b');
    await until(() => events.some((e) => e.type === 'modify' && e.path === `déjà/${NFC_NAME}`), 5000, 'modify under NFD folder');
    await c.rescan();
    await sleep(400);
    expect(events.filter((e) => e.type === 'delete')).toEqual([]);
    expect(events.filter((e) => e.type === 'create' && e.path === `déjà/${NFC_NAME}`)).toHaveLength(1);
  });

  it('lists the NFC entry once and logs the folder when both spellings exist', async () => {
    const { c, home } = await vaultConn((v) => {
      fs.mkdirSync(path.join(v, 'notes'));
      fs.writeFileSync(path.join(v, 'notes', NFC_NAME), 'nfc');
      fs.writeFileSync(path.join(v, 'notes', NFD_NAME), 'nfd');
    });
    expect((await c.listAll()).map((e) => e.path).sort()).toEqual(['notes', `notes/${NFC_NAME}`]);
    expect((await c.readText(`notes/${NFC_NAME}`)).text).toBe('nfc');
    const log = fs.readFileSync(path.join(home.state, 'tessera-server', 'server.log'), 'utf8');
    expect(log.match(/differ only in Unicode normalization/g)).toHaveLength(1);
    expect(log).toContain('folder notes ');
    expect(log).not.toContain('caf');
  });
});
