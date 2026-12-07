import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRemoteCommand,
  buildSshArgs,
  loadBundle,
  MARK,
  shellQuote,
  validateHash,
  validateHost,
  validateNodePath,
  type Bundle,
} from '../../electron/remote/bootstrap';
import { classifyStartFailure, RemoteConnection, RemoteStartError } from '../../electron/remote/connection';
import { buildServerBundle, connect, localSpawn, makeHome, nodePath, tempDir, type Home } from './remote_testkit';

let bundle: Bundle;
let bundlePath: string;
beforeAll(async () => {
  bundlePath = await buildServerBundle();
  bundle = await loadBundle(bundlePath);
});

const shells = ['sh', ...(spawnSync('sh', ['-c', 'command -v dash']).status === 0 ? ['dash'] : [])];

interface Run {
  lines: string[];
  code: number | null;
  stderr: string;
}

/**
 * Runs the remote command the way sshd hands it to a login shell. `upload` decides what to send on
 * NEED; after EXEC stdin is closed, so a started server exits at once.
 */
function runBootstrap(shell: string, home: Home, opts: { upload?: (b: Buffer) => Buffer | 'half'; nodePath?: string; reinstall?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<Run> {
  const cmd = buildRemoteCommand({ bundleHash: bundle.hash, bundleSize: bundle.data.length, nodePath: 'nodePath' in opts ? opts.nodePath : nodePath, reinstall: opts.reinstall });
  return new Promise((resolve) => {
    const child = spawn(shell, ['-c', cmd], { env: { ...home.env, ...opts.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: string[] = [];
    let buf = '';
    let stderr = '';
    child.stderr.on('data', (b) => (stderr += b));
    child.stdout.on('data', (b: Buffer) => {
      buf += b.toString('latin1');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.startsWith(MARK)) continue;
        lines.push(line);
        if (line.startsWith(`${MARK}NEED`)) {
          const data = opts.upload ? opts.upload(bundle.data) : bundle.data;
          if (data === 'half') child.stdin.end(bundle.data.subarray(0, bundle.data.length >> 1));
          else child.stdin.write(data);
        }
        if (line === `${MARK}EXEC`) child.stdin.end();
      }
    });
    child.on('close', (code) => resolve({ lines, code, stderr }));
  });
}

const installed = (home: Home) => path.join(home.state, 'tessera-server', bundle.hash, 'tessera-server.mjs');
const leftovers = (home: Home) => (fs.existsSync(path.join(home.state, 'tessera-server')) ? fs.readdirSync(path.join(home.state, 'tessera-server')).filter((n) => n !== 'server.log') : []);

function fakeNode(version: string): string {
  const dir = tempDir('tessera-fakenode-');
  const file = path.join(dir, 'node');
  fs.writeFileSync(file, `#!/bin/sh\necho ${version}\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

describe('input validation', () => {
  it('rejects hostile hosts and accepts ordinary ones', () => {
    for (const bad of ['', '-oProxyCommand=touch /tmp/x', '-p22', 'a b', 'a;b', 'a|b', '$(id)', '`id`', 'a\nb', "a'b", 'a"b', 'host/../x', 'a&b', 'x'.repeat(300)]) {
      expect(() => validateHost(bad), bad).toThrow(/EINVAL/);
    }
    for (const good of ['bigbox', 'alice@bigbox', 'build-01.example.org', '[2001:db8::1]', 'user@192.0.2.1', 'host_name']) expect(validateHost(good)).toBe(good);
    expect(() => new RemoteConnection({ host: '-oProxyCommand=x', root: null, bundlePath: 'x', appVersion: 't' })).toThrow(/EINVAL/);
  });

  it('rejects unsafe node paths and bad hashes', () => {
    for (const bad of ['node', 'bin/node', '/usr/bin/no de', "/x/'node", '/x/$(id)', '/x/`id`', '/x;rm', '/x\nnode', '/x/"n"', '/x/n\\']) {
      expect(() => validateNodePath(bad), bad).toThrow(/EINVAL/);
    }
    expect(validateNodePath('/opt/node-v20.1.0+custom/bin/node')).toBe('/opt/node-v20.1.0+custom/bin/node');
    for (const bad of ['', 'abc', 'G'.repeat(64), 'A'.repeat(64), `${'a'.repeat(64)};`]) expect(() => validateHash(bad)).toThrow(/EINVAL/);
    expect(() => buildRemoteCommand({ bundleHash: 'nothex', bundleSize: 1 })).toThrow(/EINVAL/);
    expect(() => buildRemoteCommand({ bundleHash: bundle.hash, bundleSize: 1, nodePath: '/x;y' })).toThrow(/EINVAL/);
  });

  it('puts -- before the host and the whole command in one argument', () => {
    const cmd = buildRemoteCommand({ bundleHash: bundle.hash, bundleSize: 10, nodePath: '/usr/local/bin/node' });
    const args = buildSshArgs('alice@bigbox', cmd);
    expect(args).toEqual(['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', 'alice@bigbox', cmd]);
    expect(cmd.startsWith("sh -c '")).toBe(true);
    expect(cmd).not.toContain('\n');
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });
});

describe.each(shells)('bootstrap under %s', (shell) => {
  let home: Home;
  afterEach(() => fs.rmSync(home.home, { recursive: true, force: true }));

  it('uploads on the first run, verifies, installs and starts; the second run skips the upload', async () => {
    home = makeHome();
    const first = await runBootstrap(shell, home);
    expect(first.lines).toEqual([`${MARK}NEED ${bundle.hash} ${bundle.data.length}`, `${MARK}EXEC`]);
    expect(first.code).toBe(0);
    expect(fs.readFileSync(installed(home)).equals(bundle.data)).toBe(true);
    expect(fs.statSync(path.join(home.state, 'tessera-server')).mode & 0o777).toBe(0o700);
    const second = await runBootstrap(shell, home);
    expect(second.lines).toEqual([`${MARK}EXEC`]);
    expect(second.code).toBe(0);
    expect(fs.readFileSync(path.join(home.state, 'tessera-server', 'server.log'), 'utf8')).toMatch(/start test/);
    const again = await runBootstrap(shell, home, { reinstall: true });
    expect(again.lines[0]).toMatch(/NEED/);
  });

  it('rejects a corrupted or short upload and leaves nothing in place', async () => {
    home = makeHome();
    const bad = await runBootstrap(shell, home, {
      upload: (b) => {
        const c = Buffer.from(b);
        c[100] ^= 0xff;
        return c;
      },
    });
    expect(bad.lines[1]).toMatch(new RegExp(`^${MARK}ERR bad-hash [0-9a-f]{64}$`));
    expect(bad.code).not.toBe(0);
    expect(fs.existsSync(installed(home))).toBe(false);
    expect(leftovers(home)).toEqual([]);
    const short = await runBootstrap(shell, home, { upload: () => 'half' });
    expect(short.lines[1]).toMatch(new RegExp(`^${MARK}ERR (bad-hash|upload-failed)`));
    expect(leftovers(home)).toEqual([]);
  });

  it('reports a node that is too old, and none at all', async () => {
    home = makeHome();
    const old = fakeNode('v18.19.1');
    const env = { PATH: `${path.dirname(old)}:/usr/bin:/bin` };
    const tooOld = await runBootstrap(shell, home, { nodePath: old, env });
    expect(tooOld.lines).toEqual([`${MARK}ERR node-too-old v18.19.1`]);
    expect(tooOld.code).toBe(3);
    if (!fs.existsSync('/usr/bin/node') && !fs.existsSync('/bin/node')) {
      const none = await runBootstrap(shell, home, { nodePath: undefined, env: { PATH: '/usr/bin:/bin' } });
      expect(none.lines).toEqual([`${MARK}ERR node-missing`]);
    }
  });

  it('falls through an old explicit node to a newer one on PATH or in the mise shims folder', async () => {
    home = makeHome();
    const old = fakeNode('v16.0.0');
    const viaPath = await runBootstrap(shell, home, { nodePath: old, env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(viaPath.lines).toEqual([`${MARK}NEED ${bundle.hash} ${bundle.data.length}`, `${MARK}EXEC`]);
    const shims = path.join(home.home, '.local/share/mise/shims');
    fs.mkdirSync(shims, { recursive: true });
    fs.symlinkSync(process.execPath, path.join(shims, 'node'));
    const viaMise = await runBootstrap(shell, home, { nodePath: old, env: { PATH: '/usr/bin:/bin' } });
    expect(viaMise.lines).toEqual([`${MARK}EXEC`]);
  });

  it('skips junk printed by shell startup files before the marker', async () => {
    home = makeHome();
    const c = await connect(null, home, { spawn: localSpawn({ env: home.env, shell, junk: `Welcome!\n${MARK}NOT-A-COMMAND\n\x00\x01binary\nno newline at the end` }) });
    try {
      expect((await c.serverInfo()).mode).toBe('browse');
    } finally {
      c.close();
    }
  });
});

describe('start-up failures', () => {
  it('turns an old node into a node-too-old error that names the requirement', async () => {
    const home = makeHome({ PATH: '/usr/bin:/bin' });
    const old = fakeNode('v18.19.1');
    const err = await connect(null, home, { nodePath: old }).catch((e) => e);
    expect(err).toBeInstanceOf(RemoteStartError);
    expect(err.kind).toBe('node-too-old');
    expect(err.message).toMatch(/Node 20 or newer is required on the server; it has v18\.19\.1/);
  });

  it('classifies common ssh failures from stderr and keeps stderr verbatim', () => {
    const cases: [string, string][] = [
      ['alice@bigbox: Permission denied (publickey).', 'auth'],
      ['Host key verification failed.', 'host-key'],
      ['@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@', 'host-key'],
      ['ssh: Could not resolve hostname nope: nodename nor servname provided, or not known', 'dns'],
      ['ssh: connect to host 192.0.2.1 port 22: Operation timed out', 'timeout'],
      ['ssh: connect to host bigbox port 22: Connection refused', 'refused'],
      ['something else', 'unknown'],
    ];
    for (const [stderr, kind] of cases) {
      const e = classifyStartFailure(new Error('exited'), stderr, 255);
      expect(e.kind, stderr).toBe(kind);
      expect(e.stderr).toBe(stderr);
    }
    const missing = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT', syscall: 'spawn ssh' });
    expect(classifyStartFailure(missing, '', null).kind).toBe('ssh-missing');
  });

  it('classifies from stderr that arrives just before ssh exits', async () => {
    const spawnFn = () => spawn('sh', ['-c', 'echo "alice@bigbox: Permission denied (publickey)." >&2; exit 255'], { stdio: ['pipe', 'pipe', 'pipe'] });
    for (let i = 0; i < 30; i++) {
      const c = new RemoteConnection({ host: 'bigbox', root: null, bundlePath, appVersion: 't', spawn: spawnFn, connectTimeoutMs: 5000 });
      const err = await c.open().catch((e) => e);
      expect(err.kind, `run ${i}`).toBe('auth');
      expect(err.exitCode).toBe(255);
      expect(c.stderrLines().join('\n')).toContain('Permission denied');
    }
  });

  it('reports a spawn failure of the ssh binary', async () => {
    const home = makeHome();
    const c = new RemoteConnection({ host: 'h', root: null, bundlePath, appVersion: 't', sshPath: path.join(home.home, 'no-such-ssh'), connectTimeoutMs: 5000 });
    await expect(c.open()).rejects.toMatchObject({ kind: 'ssh-missing' });
    expect(c.state).toBe('failed');
  });
});
