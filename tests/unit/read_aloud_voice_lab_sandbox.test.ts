import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveEnv, voiceLabProfile, voiceLabTestRuntime } from '../../electron/readAloud/voiceLab';

// The voice lab helper runs third-party Python with the note's text. These tests run real probes
// under the generated Seatbelt profile; a string check would not show what the kernel enforces.

const SANDBOX = '/usr/bin/sandbox-exec';
const canSandbox = process.platform === 'darwin' && existsSync(SANDBOX);
const node = realpathSync(process.execPath);
const nodePrefix = path.dirname(path.dirname(node));

let root: string;
beforeAll(async () => {
  root = realpathSync(await mkdtemp(path.join(os.tmpdir(), 'tessera-sandbox-probe-')));
});
afterAll(() => rm(root, { recursive: true, force: true }));

function run(profile: string, command: string, args: string[], cwd: string) {
  return spawnSync(SANDBOX, ['-p', profile, command, ...args], { cwd, encoding: 'utf8', timeout: 30_000 });
}

const PROBE = `
const fs = require('node:fs'); const net = require('node:net'); const cp = require('node:child_process');
const dns = require('node:dns'); const dgram = require('node:dgram');
const [home, tmp, port] = process.argv.slice(2);
const r = {};
const t = (k, f) => { try { f(); r[k] = 'ok'; } catch (e) { r[k] = e.code ?? String(e.message); } };
t('writeHome', () => fs.writeFileSync(home + '/written.txt', 'x'));
t('readHome', () => fs.readFileSync(home + '/secret.txt'));
t('writeTmp', () => fs.writeFileSync(tmp + '/written.txt', 'x'));
t('readTmp', () => fs.readFileSync(tmp + '/written.txt'));
t('spawn', () => { const s = cp.spawnSync('/bin/echo', ['hi']); if (s.error) throw s.error; });
const s = net.connect(Number(port), '127.0.0.1');
s.on('connect', () => { r.tcp = 'ok'; s.destroy(); udp(); });
s.on('error', (e) => { r.tcp = e.code; udp(); });
function udp() {
  const u = dgram.createSocket('udp4');
  u.on('error', (e) => { r.udp = e.code; lookup(); });
  u.send(Buffer.from('x'), 53, '127.0.0.1', (e) => { r.udp = e ? e.code : 'ok'; try { u.close(); } catch {} lookup(); });
}
function lookup() { dns.lookup('localhost', (e) => { r.dns = e ? e.code : 'ok'; console.log(JSON.stringify(r)); }); }
`;

describe.skipIf(!canSandbox)('the voice lab sandbox, probed', () => {
  it('denies home reads and writes, other programs, TCP, UDP and name lookups', async () => {
    const home = path.join(root, 'home');
    const tmp = path.join(root, 'tmp');
    const code = path.join(root, 'probe');
    await Promise.all([mkdir(home), mkdir(tmp), mkdir(code)]);
    await writeFile(path.join(home, 'secret.txt'), 'fixture');
    await writeFile(path.join(code, 'probe.cjs'), PROBE);
    const server = createServer((c) => c.destroy());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = String((server.address() as { port: number }).port);
    try {
      const profile = voiceLabProfile({ executables: [node], readRoots: [nodePrefix, code], tmp, links: [] });
      const args = [path.join(code, 'probe.cjs'), home, tmp, port];
      // Without the profile every probe succeeds, so each denial below is the profile's doing.
      const open = spawnSync(node, args, { cwd: tmp, encoding: 'utf8' });
      expect(JSON.parse(open.stdout)).toEqual({ writeHome: 'ok', readHome: 'ok', writeTmp: 'ok', readTmp: 'ok', spawn: 'ok', tcp: 'ok', udp: 'ok', dns: 'ok' });
      await rm(path.join(home, 'written.txt'));
      await rm(path.join(tmp, 'written.txt'));
      const boxed = run(profile, node, args, tmp);
      expect(boxed.stderr).toBe('');
      const r = JSON.parse(boxed.stdout);
      expect(r).toMatchObject({ writeHome: 'EPERM', readHome: 'EPERM', writeTmp: 'ok', readTmp: 'ok', spawn: 'EPERM', tcp: 'EPERM', udp: 'EPERM' });
      expect(r.dns).not.toBe('ok');
      expect(existsSync(path.join(home, 'written.txt'))).toBe(false);
    } finally {
      server.close();
    }
  });

  it('keeps preferences, the pasteboard and Launch Services out of reach', async () => {
    const tmp = path.join(root, 'services');
    await mkdir(tmp);
    // Each probe binary is the profile's one allowed program, so a failure comes from the service rules.
    const allow = (bin: string) => voiceLabProfile({ executables: [bin], readRoots: [], tmp, links: [] });
    const domain = `com.tessera.sandbox-probe.${process.pid}`;
    try {
      // The program itself must run: a profile sandbox-exec rejects would pass these checks for nothing.
      expect(run(allow('/usr/bin/defaults'), '/usr/bin/defaults', ['write', domain, 'probe', 'written'], tmp).stderr).not.toMatch(/sandbox-exec:/);
      expect(spawnSync('/usr/bin/defaults', ['read', domain, 'probe'], { encoding: 'utf8' }).status).not.toBe(0);
    } finally {
      spawnSync('/usr/bin/defaults', ['delete', domain]);
    }
    // pbpaste succeeds outside even when the pasteboard is empty. Its output is never read here.
    expect(spawnSync('/usr/bin/pbpaste', ['-pboard', 'ruler'], { stdio: 'ignore' }).status).toBe(0);
    const paste = run(allow('/usr/bin/pbpaste'), '/usr/bin/pbpaste', ['-pboard', 'ruler'], tmp);
    expect(paste.stderr).not.toMatch(/sandbox-exec:/);
    expect(paste.status).not.toBe(0);
    // A scheme no app handles, so nothing could launch even if Launch Services answered.
    const open = run(allow('/usr/bin/open'), '/usr/bin/open', [`tessera-sandbox-probe-${process.pid}://x`], tmp);
    expect(open.stderr).not.toMatch(/sandbox-exec:/);
    expect(open.status).not.toBe(0);
  });

  it('lets only the listed interpreter run', async () => {
    const tmp = path.join(root, 'exec');
    await mkdir(tmp);
    const profile = voiceLabProfile({ executables: [node], readRoots: [nodePrefix], tmp, links: [] });
    expect(run(profile, node, ['-e', 'process.stdout.write("ran")'], tmp).stdout).toBe('ran');
    for (const bin of ['/usr/bin/open', '/usr/bin/defaults', '/bin/sh', '/usr/bin/curl']) {
      expect(run(profile, bin, ['--version'], tmp).stderr).toMatch(/Operation not permitted/);
    }
  });
});

describe('the profile of a runtime pack helper', () => {
  it('leaves the GPU out and lets data folders be read but not loaded as code', () => {
    const base = { executables: ['/x/python'], readRoots: ['/x/pack'], tmp: '/x/tmp', links: [] };
    const lab = voiceLabProfile(base);
    expect(lab).toContain('AGXDeviceUserClient');
    expect(lab).toContain('com.apple.MTLCompilerService');
    const pack = voiceLabProfile({ ...base, dataRoots: ['/x/models'], gpu: false });
    expect(pack).not.toMatch(/iokit-open|mach-lookup/);
    const line = (rule: string) => pack.split('\n').find((l) => l.startsWith(`(allow ${rule} `))!;
    expect(line('file-read*')).toContain('(subpath "/x/models")');
    expect(line('file-read-metadata')).toContain('(path-ancestors "/x/models")');
    expect(line('file-map-executable')).toContain('(subpath "/x/pack")');
    expect(line('file-map-executable')).not.toContain('/x/models');
    expect(line('file-write*')).not.toContain('/x/models');
    expect(pack.endsWith('(deny network*)')).toBe(true);
  });
});

describe('interpreter folders the helper may read', () => {
  /** A lab environment whose interpreter lives in `prefix`, laid out as uv and python.org install it. */
  async function env(name: string, prefix: string, landmark = true) {
    const lab = path.join(root, name);
    await mkdir(path.join(prefix, 'bin'), { recursive: true });
    if (landmark) {
      await mkdir(path.join(prefix, 'lib', 'python3.13'), { recursive: true });
      await writeFile(path.join(prefix, 'lib', 'python3.13', 'os.py'), '');
    }
    await writeFile(path.join(prefix, 'bin', 'python3.13'), '', { mode: 0o755 }).catch(() => {});
    await mkdir(path.join(lab, 'env', 'notorch', 'bin'), { recursive: true });
    await writeFile(path.join(lab, 'env', 'notorch', 'pyvenv.cfg'), `home = ${path.join(prefix, 'bin')}\n`);
    await symlink(path.join(prefix, 'bin', 'python3.13'), path.join(lab, 'env', 'notorch', 'bin', 'python'));
    return lab;
  }

  it('reads an interpreter install with its standard library', async () => {
    const prefix = path.join(root, 'cpython-3.13');
    const lab = await env('lab-good', prefix);
    const r = await resolveEnv(lab, 'notorch', { home: path.join(root, 'fake-home'), vaults: [] });
    expect(r.readRoots).toEqual(expect.arrayContaining([prefix, path.join(lab, 'env', 'notorch')]));
    expect(r.executables).toEqual(expect.arrayContaining([path.join(prefix, 'bin', 'python3.13')]));
  });

  it('refuses a folder without a Python standard library', async () => {
    const lab = await env('lab-nolib', path.join(root, 'not-python'), false);
    await expect(resolveEnv(lab, 'notorch', { home: path.join(root, 'fake-home'), vaults: [] })).rejects.toThrow(/not a Python installation/);
  });

  it('refuses an interpreter folder that is or holds the home folder', async () => {
    const home = path.join(root, 'home-as-python');
    const lab = await env('lab-home', home);
    await expect(resolveEnv(lab, 'notorch', { home, vaults: [] })).rejects.toThrow(/home folder/);
    const inner = path.join(root, 'holder', 'user');
    await mkdir(inner, { recursive: true });
    const lab2 = await env('lab-holder', path.join(root, 'holder'));
    await expect(resolveEnv(lab2, 'notorch', { home: inner, vaults: [] })).rejects.toThrow(/home folder/);
  });

  it('refuses an interpreter folder that is or holds a vault', async () => {
    const prefix = path.join(root, 'vault-python');
    const lab = await env('lab-vault', prefix);
    await expect(resolveEnv(lab, 'notorch', { home: path.join(root, 'fake-home'), vaults: [prefix] })).rejects.toThrow(/vault/);
    await expect(resolveEnv(lab, 'notorch', { home: path.join(root, 'fake-home'), vaults: [path.join(prefix, 'lib')] })).rejects.toThrow(/vault/);
  });

  it('reads an interpreter folder inside a vault, which exposes nothing else of it', async () => {
    const vault = path.join(root, 'vault-above');
    const prefix = path.join(vault, '.venv-python');
    const lab = await env('lab-in-vault', prefix);
    await expect(resolveEnv(lab, 'notorch', { home: path.join(root, 'fake-home'), vaults: [vault] })).resolves.toMatchObject({ readRoots: expect.arrayContaining([prefix]) });
  });
});

describe('the test runtime seam', () => {
  it('is honored only in an unpackaged build', () => {
    const env = { TESSERA_VOICE_LAB_TEST_RUNTIME: node };
    expect(voiceLabTestRuntime(env, false)).toBe(node);
    expect(voiceLabTestRuntime(env, true)).toBeUndefined();
    expect(voiceLabTestRuntime({}, false)).toBeUndefined();
    expect(voiceLabTestRuntime({ TESSERA_VOICE_LAB_TEST_RUNTIME: 'relative/node' }, false)).toBeUndefined();
  });
});

