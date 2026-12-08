/**
 * Remote vault suite against a real host: the system `ssh`, a real Linux server and the installed server
 * bundle. See README.md in this folder. `TESSERA_REAL_SSH_LOCAL=1` swaps `ssh` for a local shell so the
 * suite itself can be debugged without a host.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { DirEntry, FsEvent } from '../../src/core/fs/VaultFS';
import { buildSshArgs, loadBundle, shellQuote as q, type Bundle } from '../../electron/remote/bootstrap';
import { RemoteConnection, RemoteStartError, type ConnectionState, type RemoteConnectionOptions, type SpawnFn } from '../../electron/remote/connection';
import { RemoteVaults } from '../../electron/remote/manager';
import { errorCode, type WatchStatusInfo, type WriteMatch } from '../../electron/remote/protocol';
import { makeHome, nodePath as localNodePath, sleep, tempDir, until, type Home } from '../unit/remote_testkit';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const LOCAL = process.env.TESSERA_REAL_SSH_LOCAL === '1';
const SUITE = '_real_ssh_test';
const ID = 'vault-real-ssh';

// ---- configuration ---------------------------------------------------------------------------

let HOST = process.env.TESSERA_REAL_SSH_HOST ?? '';
let ROOT = (process.env.TESSERA_REAL_SSH_ROOT ?? '').replace(/\/+$/, '');
let COPY = process.env.TESSERA_REAL_SSH_LOCAL_COPY ?? '';
let NODE: string | undefined = process.env.TESSERA_REAL_SSH_NODE || undefined;
let home: Home | null = null;
const scratch: string[] = [];

const P = (rel = '') => (rel ? `${ROOT}/${SUITE}/${rel}` : `${ROOT}/${SUITE}`);
const S = (rel: string) => `${SUITE}/${rel}`;

// ---- the one seam for server-side side effects -----------------------------------------------

interface Shell {
  code: number | null;
  stdout: string;
  stderr: string;
  /** performance.now() when the first stdout bytes arrived, i.e. when the command's last echo ran. */
  tOut: number;
}

/** Runs a command on the server: the system `ssh` in real mode, a local `sh` in local mode. */
function server(cmd: string, input?: string | Buffer): Promise<Shell> {
  return new Promise((resolve, reject) => {
    const wrapped = `sh -c ${q(cmd)}`;
    const child = LOCAL
      ? nodeSpawn('sh', ['-c', wrapped], { env: home!.env, stdio: ['pipe', 'pipe', 'pipe'] })
      : nodeSpawn('ssh', buildSshArgs(HOST, wrapped), { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let tOut = 0;
    child.stdout!.on('data', (b: Buffer) => {
      if (!tOut) tOut = performance.now();
      out.push(b);
    });
    child.stderr!.on('data', (b: Buffer) => err.push(b));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), tOut }));
    child.stdin!.on('error', () => {});
    child.stdin!.end(input);
  });
}

/** Runs a command that must succeed; returns stdout without the trailing newline. */
async function ok(cmd: string): Promise<string> {
  const r = await server(cmd);
  if (r.code !== 0) throw new Error(`server command failed (${r.code}): ${cmd}\n${r.stderr}`);
  return r.stdout.replace(/\n$/, '');
}

const modeOf = (p: string) => ok(`stat -c %a ${q(p)} 2>/dev/null || stat -f %Lp ${q(p)}`);
const linksOf = (p: string) => ok(`stat -c %h ${q(p)} 2>/dev/null || stat -f %l ${q(p)}`);
const catOf = (p: string) => ok(`cat ${q(p)}`);
const sha256Of = async (p: string) => (await ok(`(sha256sum ${q(p)} 2>/dev/null || shasum -a 256 ${q(p)}) | cut -d' ' -f1`)).trim();
const exists = async (p: string) => (await server(`test -e ${q(p)} || test -L ${q(p)}`)).code === 0;
const lsOf = async (dir: string) => (await ok(`ls -1A ${q(dir)}`)).split('\n').filter(Boolean);
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(typeof b === 'string' ? Buffer.from(b, 'utf8') : b).digest('hex');

// ---- connections -----------------------------------------------------------------------------

let bundle: Bundle;
let bundleOwn = false;
let statePath = '';
const opened: RemoteConnection[] = [];

interface SpawnRecord {
  bundleSent: boolean;
}

interface Link {
  spawn: SpawnFn;
  children: ChildProcess[];
  spawns: SpawnRecord[];
  /** Kills every running `ssh` and makes new ones fail like a refused connection until `up()`. */
  down(): void;
  up(): void;
  /** Kills every running `ssh` and lets new ones start. */
  killAll(): void;
}

function makeLink(env?: NodeJS.ProcessEnv): Link {
  const link: Link = {
    children: [],
    spawns: [],
    down() {
      blocked = true;
      link.killAll();
    },
    up() {
      blocked = false;
    },
    killAll() {
      for (const c of link.children.splice(0)) c.kill('SIGKILL');
    },
    spawn: null as unknown as SpawnFn,
  };
  let blocked = false;
  link.spawn = ((cmd: string, args: string[]) => {
    if (blocked) return nodeSpawn('sh', ['-c', `echo "ssh: connect to host ${HOST} port 22: Connection refused" >&2; exit 255`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const child = LOCAL ? nodeSpawn('sh', ['-c', args[args.length - 1]], { env: env ?? home!.env, stdio: ['pipe', 'pipe', 'pipe'] }) : nodeSpawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const rec: SpawnRecord = { bundleSent: false };
    link.spawns.push(rec);
    link.children.push(child);
    child.on('exit', () => {
      const i = link.children.indexOf(child);
      if (i >= 0) link.children.splice(i, 1);
    });
    const stdin = child.stdin as unknown as { write: (chunk: Uint8Array, ...rest: unknown[]) => boolean };
    const write = stdin.write.bind(stdin);
    stdin.write = (chunk: Uint8Array, ...rest: unknown[]) => {
      if (chunk.length === bundle.data.length) rec.bundleSent = true;
      return write(chunk, ...rest);
    };
    return child;
  }) as SpawnFn;
  return link;
}

const mainLink = () => (mainLinkValue ??= makeLink());
let mainLinkValue: Link | null = null;

function newConnection(root: string | null, over: Partial<RemoteConnectionOptions> = {}, link: Link = mainLink()): RemoteConnection {
  const c = new RemoteConnection({
    host: HOST,
    root,
    bundlePath: bundlePath,
    appVersion: 'real-ssh-test',
    nodePath: NODE,
    spawn: link.spawn,
    connectTimeoutMs: 90_000,
    ...over,
  });
  opened.push(c);
  return c;
}

async function open(root: string | null, over: Partial<RemoteConnectionOptions> = {}, link: Link = mainLink()): Promise<RemoteConnection> {
  const c = newConnection(root, over, link);
  await c.open();
  return c;
}

let bundlePath = '';

/** Builds the server bundle with the options of the server entry in scripts/build_electron_main.mjs. */
async function buildOwnBundle(): Promise<string> {
  const out = path.join(tempDir('tessera-real-ssh-bundle-'), 'tessera-server.mjs');
  scratch.push(path.dirname(out));
  await build({
    absWorkingDir: repo,
    entryPoints: ['server/main.ts'],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    alias: { '@': './src' },
    // A version string of its own gives this suite its own bundle hash, so removing its install never touches the app's.
    define: { __TESSERA_APP_VERSION__: JSON.stringify('real-ssh-test') },
    sourcemap: false,
    logLevel: 'silent',
  });
  return out;
}

// ---- small helpers ---------------------------------------------------------------------------

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const timings: Record<string, string> = {};
const notes: string[] = [];
const note = (s: string) => notes.push(s);
const fmt = (ms: number) => `${ms.toFixed(1)} ms`;
const rate = (bytes: number, ms: number) => `${(bytes / 1e6 / (ms / 1000)).toFixed(1)} MB/s`;

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const r = await f();
  return [r, performance.now() - t];
}

async function expectCode(p: Promise<unknown>, code: string): Promise<Error> {
  try {
    await p;
  } catch (e) {
    expect(errorCode(e), (e as Error).message).toBe(code);
    return e as Error;
  }
  throw new Error(`expected ${code}, but the call succeeded`);
}

async function expectStartKind(p: Promise<unknown>, kind: string): Promise<RemoteStartError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(RemoteStartError);
    expect((e as RemoteStartError).kind, (e as Error).message + '\n' + (e as RemoteStartError).stderr).toBe(kind);
    return e as RemoteStartError;
  }
  throw new Error(`expected start error ${kind}, but the connection opened`);
}

type Timed = FsEvent & { t: number };

function collect(c: RemoteConnection) {
  const events: Timed[] = [];
  const off = c.onFsEvents((es) => {
    const t = performance.now();
    for (const e of es) events.push({ ...e, t });
  });
  const has = (type: FsEvent['type'], p: string) => events.find((e) => e.type === type && e.path === p);
  return { events, off, has };
}

function randomBytes(n: number): Buffer {
  const block = crypto.randomBytes(Math.min(n, 1 << 20));
  const out = Buffer.allocUnsafe(n);
  for (let o = 0; o < n; o += block.length) block.copy(out, o, 0, Math.min(block.length, n - o));
  // Mix a counter in so that the repeated block does not make chunks identical.
  for (let o = 0; o + 8 <= n; o += 65536) out.writeUInt32LE((o / 65536) >>> 0, o);
  return out;
}

const isMarkdown = (p: string) => p.toLowerCase().endsWith('.md');
const isHidden = (p: string) => p.split('/').some((s) => s.startsWith('.'));

interface LocalFile {
  size: number;
  abs: string;
}

/** Regular files and folders of the local copy that the server lists: no dot entries, no symlinks or special files. */
function walkLocal(dir: string, rel = '', files = new Map<string, LocalFile>(), folders = new Set<string>()) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    const abs = path.join(dir, d.name);
    const r = (rel ? `${rel}/${d.name}` : d.name).normalize('NFC');
    if (d.isDirectory()) {
      folders.add(r);
      walkLocal(abs, r, files, folders);
    } else if (d.isFile()) files.set(r, { size: fs.statSync(abs).size, abs });
  }
  return { files, folders };
}

function writeSmallVault(dir: string): void {
  const put = (rel: string, data: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };
  for (let i = 0; i < 24; i++) put(`${['', 'daily/', 'projects/alpha/', 'projects/beta/'][i % 4]}note-${i}.md`, `---\ntags: [t${i % 3}]\n---\n# Note ${i}\n\n${'Lorem ipsum dolor sit amet. '.repeat(10 + i)}\n[[note-${(i + 1) % 24}]]\n`);
  put('bom-crlf.md', Buffer.from('﻿line one\r\nline two\r\n', 'utf8'));
  put('empty.md', '');
  put('unicode-ünï.md', 'Zażółć gęślą jaźń 😀\n');
  put('img/photo.png', crypto.randomBytes(5000));
  put('data/blob.bin', crypto.randomBytes(70_000));
  put('files/paper.pdf', crypto.randomBytes(300_000));
  put('.obsidian/app.json', '{}');
}

// ---- setup and teardown ----------------------------------------------------------------------

beforeAll(async () => {
  if (LOCAL) {
    home = makeHome();
    scratch.push(home.home);
    HOST = 'loopback';
    ROOT = tempDir('tessera-real-ssh-root-');
    COPY = tempDir('tessera-real-ssh-copy-');
    scratch.push(ROOT, COPY);
    writeSmallVault(ROOT);
    fs.cpSync(ROOT, COPY, { recursive: true });
    NODE = localNodePath;
  } else {
    const missing = ['TESSERA_REAL_SSH_HOST', 'TESSERA_REAL_SSH_ROOT', 'TESSERA_REAL_SSH_LOCAL_COPY'].filter((k) => !process.env[k]);
    if (missing.length) throw new Error(`set ${missing.join(', ')} (see tests/real-ssh/README.md)`);
    if (!ROOT.startsWith('/')) throw new Error('TESSERA_REAL_SSH_ROOT must be an absolute path on the server');
    if (!fs.statSync(COPY).isDirectory()) throw new Error('TESSERA_REAL_SSH_LOCAL_COPY must be a folder');
  }
  if (process.env.TESSERA_SERVER_BUNDLE) bundlePath = path.resolve(process.env.TESSERA_SERVER_BUNDLE);
  else {
    bundlePath = await buildOwnBundle();
    bundleOwn = true;
  }
  bundle = await loadBundle(bundlePath);
  statePath = await ok('echo "${XDG_STATE_HOME:-$HOME/.local/state}/tessera-server"');
  // Leftovers of an aborted run. The path is checked, because this is the only `rm -rf` of the suite.
  if (!P().endsWith(`/${SUITE}`) || ROOT.length < 2) throw new Error('refusing to clean an odd path');
  await ok(`rm -rf ${q(P())}`);
  if (bundleOwn && !LOCAL) await ok(`rm -rf ${q(`${statePath}/${bundle.hash}`)}`);
});

let serverCountBefore: { own: string; all: string } = { own: 'n/a', all: 'n/a' };

afterAll(async () => {
  for (const c of opened.splice(0)) c.close();
  try {
    if (P().endsWith(`/${SUITE}`)) await ok(`rm -rf ${q(P())}`);
    if (bundleOwn && !LOCAL && statePath) await ok(`rm -rf ${q(`${statePath}/${bundle.hash}`)}`);
  } catch (e) {
    console.log(`cleanup on the server failed: ${(e as Error).message}`);
  }
  for (const d of scratch) fs.rmSync(d, { recursive: true, force: true });
  const rows = Object.entries(timings).map(([measure, value]) => ({ measure, value }));
  console.log(`\nTiming (${LOCAL ? 'local shell, no network' : `host ${HOST}`})`);
  console.table(rows);
  for (const n of notes) console.log(`note: ${n}`);
});

// ---- shared state between the ordered tests --------------------------------------------------

let conn: RemoteConnection;
let uname = '';
const isLinux = () => uname === 'Linux';
let localFiles = new Map<string, LocalFile>();
let localFolders = new Set<string>();

describe('remote vault over a real ssh connection', () => {
  // ---- transport and bootstrap ---------------------------------------------------------------

  test('01 first connection installs the server', async () => {
    uname = await ok('uname -s');
    serverCountBefore = {
      own: (await ok(`pgrep -f ${q(`[t]essera-server/${bundle.hash}/`)} | wc -l || true`).catch(() => 'n/a')).trim(),
      all: (await ok(`pgrep -f ${q('[t]essera-server/')} | wc -l || true`).catch(() => 'n/a')).trim(),
    };
    // The suite's own bundle is removed before the run; a bundle given by TESSERA_SERVER_BUNDLE may be installed already.
    const coldInstall = LOCAL || bundleOwn;
    if (coldInstall) expect(await exists(`${statePath}/${bundle.hash}`)).toBe(false);
    const link = mainLink();
    const [c, ms] = await timed(() => open(ROOT));
    conn = c;
    timings['connect cold (with upload)'] = fmt(ms);
    if (coldInstall) expect(link.spawns[0].bundleSent).toBe(true);
    expect(await exists(`${statePath}/${bundle.hash}/tessera-server.mjs`)).toBe(true);
    expect(await modeOf(statePath)).toBe('700');
    const hello = conn.serverHello!;
    expect(hello.mode).toBe('vault');
    expect(hello.bundleHash).toBe(bundle.hash);
    expect(Number(/^v(\d+)\./.exec(hello.node)?.[1])).toBeGreaterThanOrEqual(20);
    // The hello carries Node; the Git version is in server.info.
    const info = await conn.serverInfo();
    expect(info.node).toBe(hello.node);
    expect(info.git, 'Git must be installed on the server').toMatch(/^\d+\.\d+/);
    expect(info.mode).toBe('vault');
    const realRoot = await ok(`cd ${q(ROOT)} && pwd -P`);
    expect(hello.root).toBe(realRoot);
    note(`server: ${uname} ${info.arch}, node ${info.node}, git ${info.git}, bundle ${bundle.hash.slice(0, 12)} (${bundle.data.length} bytes)`);
  });

  test('02 second connection does not upload the bundle', async () => {
    const link = mainLink();
    const before = link.spawns.length;
    const [c2, ms] = await timed(() => open(ROOT));
    timings['connect warm'] = fmt(ms);
    expect(link.spawns.length).toBe(before + 1);
    expect(link.spawns[before].bundleSent).toBe(false);
    expect(c2.stderrLines().join('\n')).not.toMatch(/TESSERA-NEED/);
    expect(c2.serverHello!.bundleHash).toBe(bundle.hash);
    c2.close();
  });

  test('03a a wrong node path falls through to the next candidate or gives node-missing', async () => {
    const wrong = '/nonexistent/tessera-real-ssh/bin/node';
    if (LOCAL) {
      const env = { ...home!.env, PATH: '/usr/bin:/bin' };
      const nodeOnPath = await new Promise<string>((res) => {
        const p = nodeSpawn('sh', ['-c', 'command -v node'], { env });
        let s = '';
        p.stdout.on('data', (b: Buffer) => (s += b));
        p.on('close', () => res(s.trim()));
      });
      if (nodeOnPath) return note(`03a skipped: a node exists on the minimal PATH (${nodeOnPath})`);
      await expectStartKind(open(ROOT, { nodePath: wrong }, makeLink(env)), 'node-missing');
      return;
    }
    // The bootstrap tries the given path, then the mise shim, then `node` on PATH, so a wrong path only fails when none of those works.
    const fallback = await server(`for c in "$HOME/.local/share/mise/shims/node" "$(command -v node 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] && "$c" -v </dev/null 2>/dev/null && exit 0; done; exit 1`);
    if (fallback.code === 0) {
      const c = await open(ROOT, { nodePath: wrong });
      expect(c.serverHello!.node).toBe(fallback.stdout.trim());
      c.close();
      note(`03a: with a wrong nodePath the connection still succeeds, because ${fallback.stdout.trim()} is on the login PATH or the mise shim (documented fall-through); node-missing needs a server without any Node`);
    } else await expectStartKind(open(ROOT, { nodePath: wrong }), 'node-missing');
  });

  test('03b a host that does not resolve gives dns', async (ctx) => {
    if (LOCAL) return ctx.skip();
    const c = newConnection(null, { host: 'tessera-no-such-host.invalid', connectTimeoutMs: 30_000 });
    await expectStartKind(c.open(), 'dns');
  });

  test('03c a root that does not exist gives vault', async () => {
    const e = await expectStartKind(open(P('does-not-exist-xyz')), 'vault');
    expect(e.message).toMatch(/ENOENT|does-not-exist|exist/i);
  });

  test('04 listDirs returns the home folder and browsing down reaches the root', async () => {
    const b = await open(null);
    const h = await b.listDirs('');
    const realHome = await ok('cd "$HOME" && pwd -P');
    expect(h.path).toBe(realHome);
    if (realHome !== '/') expect(h.parent).toBe(path.posix.dirname(realHome));
    expect(Array.isArray(h.dirs)).toBe(true);
    const realRoot = await ok(`cd ${q(ROOT)} && pwd -P`);
    const parts = realRoot.split('/').filter(Boolean);
    let at = '/';
    for (const part of parts) {
      const l = await b.listDirs(at);
      expect(l.path).toBe(at);
      // Dot folders are not listed; the absolute path of a hidden step is still browsable.
      if (!part.startsWith('.')) expect(l.dirs, `${at} should list ${part}`).toContain(part);
      at = path.posix.join(at, part);
    }
    const leaf = await b.listDirs(realRoot);
    expect(leaf.path).toBe(realRoot);
    expect(leaf.parent).toBe(path.posix.dirname(realRoot));
    await expectCode(b.listAll(), 'EACCES');
    b.close();
  });

  // ---- reading -------------------------------------------------------------------------------

  test('05 listAll equals the local copy', async () => {
    const walked = walkLocal(COPY);
    localFiles = walked.files;
    localFolders = walked.folders;
    const times: number[] = [];
    let entries: DirEntry[] = [];
    for (let i = 0; i < 3; i++) {
      const [r, ms] = await timed(() => conn.listAll());
      entries = r;
      times.push(ms);
    }
    timings['listAll (median of 3)'] = `${fmt(median(times))} for ${entries.length} entries`;
    const mine = entries.filter((e) => !e.path.startsWith(SUITE));
    expect(mine.filter((e) => isHidden(e.path))).toEqual([]);
    const remoteFiles = new Map(mine.filter((e) => e.stat.type === 'file').map((e) => [e.path, e.stat.size]));
    const remoteFolders = new Set(mine.filter((e) => e.stat.type === 'folder').map((e) => e.path));
    const missing = [...localFiles.keys()].filter((p) => !remoteFiles.has(p));
    const extra = [...remoteFiles.keys()].filter((p) => !localFiles.has(p));
    expect({ missing: missing.slice(0, 10), extra: extra.slice(0, 10) }).toEqual({ missing: [], extra: [] });
    const wrongSize = [...localFiles].filter(([p, f]) => remoteFiles.get(p) !== f.size).map(([p]) => p);
    expect(wrongSize.slice(0, 10)).toEqual([]);
    expect([...remoteFolders].filter((f) => !localFolders.has(f)).slice(0, 10)).toEqual([]);
    expect([...localFolders].filter((f) => !remoteFolders.has(f)).slice(0, 10)).toEqual([]);
  });

  test('06 readTextMany and readText equal the local files byte for byte', async () => {
    const md = [...localFiles].filter(([p]) => isMarkdown(p));
    const utf8 = md.filter(([, f]) => {
      const b = fs.readFileSync(f.abs);
      return Buffer.from(b.toString('utf8'), 'utf8').equals(b);
    });
    // A note that is not valid UTF-8 decodes with replacement characters, so it cannot match byte for byte.
    if (utf8.length < md.length) note(`06: ${md.length - utf8.length} Markdown files are not valid UTF-8 and were left out of the byte comparison`);
    const paths = utf8.map(([p]) => p);
    const results: ({ text: string } | null)[] = [];
    const [, ms] = await timed(async () => {
      for (let i = 0; i < paths.length; i += 250) results.push(...(await conn.readTextMany(paths.slice(i, i + 250))));
    });
    const bytes = utf8.reduce((n, [, f]) => n + f.size, 0);
    timings[`readTextMany of ${paths.length} Markdown files (${(bytes / 1e6).toFixed(2)} MB)`] = `${fmt(ms)} (${rate(bytes, ms)})`;
    const bad: string[] = [];
    paths.forEach((p, i) => {
      const r = results[i];
      if (!r || sha(r.text) !== sha(fs.readFileSync(localFiles.get(p)!.abs))) bad.push(p);
    });
    expect(bad.slice(0, 10)).toEqual([]);
    // A missing path yields null instead of failing the batch.
    expect(await conn.readTextMany([paths[0] ?? 'x.md', 'no/such/file.md'])).toHaveLength(2);
    expect((await conn.readTextMany(['no/such/file.md']))[0]).toBeNull();

    if (!paths.length) return note('06: no Markdown files in the vault; readText timing skipped');
    const sample = paths.slice(0, 20);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const p = sample[i % sample.length];
      const [r, t] = await timed(() => conn.readText(p));
      times.push(t);
      expect(sha(r.text)).toBe(sha(fs.readFileSync(localFiles.get(p)!.abs)));
      if (i < sample.length) {
        const st = await conn.stat(p);
        expect(r.stat).toEqual(st);
        expect(r.stat.size).toBe(localFiles.get(p)!.size);
        expect(r.stat.type).toBe('file');
      }
    }
    timings['readText (median of 20)'] = fmt(median(times));
  });

  test('07 readBinary, ranged readStream and a cancelled stream', async () => {
    const bin = [...localFiles].filter(([p, f]) => !isMarkdown(p) && f.size <= 64 * 1024 * 1024).slice(0, 300);
    let total = 0;
    for (const [p, f] of bin) {
      if (total + f.size > 256 * 1024 * 1024) break;
      total += f.size;
      const got = await conn.readBinary(p);
      expect(sha(Buffer.from(got)), p).toBe(sha(fs.readFileSync(f.abs)));
    }
    note(`07: compared ${bin.length} non-Markdown files (${(total / 1e6).toFixed(1)} MB) from the vault`);

    // Own file for ranges and cancellation, independent of the vault content.
    const data = randomBytes(6 * 1024 * 1024 + 123);
    await conn.write(S('stream/range.png'), data);
    for (const [start, end] of [[100, 599], [0, 0], [data.length - 10, data.length - 1], [1_000_000, 4_999_999]] as const) {
      const rs = await conn.readStream(S('stream/range.png'), { start, end });
      expect(rs.size).toBe(data.length);
      expect([rs.start, rs.end]).toEqual([start, end]);
      const parts: Buffer[] = [];
      for await (const c of rs.chunks) parts.push(Buffer.from(c));
      expect(Buffer.concat(parts).equals(data.subarray(start, end + 1)), `range ${start}-${end}`).toBe(true);
    }
    const whole = await conn.readStream(S('stream/range.png'));
    const parts: Buffer[] = [];
    for await (const c of whole.chunks) parts.push(Buffer.from(c));
    expect(Buffer.concat(parts).equals(data)).toBe(true);

    const rs = await conn.readStream(S('stream/range.png'));
    let seen = 0;
    for await (const c of rs.chunks) {
      seen += c.length;
      rs.cancel();
      break;
    }
    expect(seen).toBeLessThan(data.length);
    expect(conn.state).toBe('connected');
    expect(await conn.ping()).toBeGreaterThan(0);
    expect(Buffer.from(await conn.readBinary(S('stream/range.png'))).equals(data)).toBe(true);

    const ac = new AbortController();
    const rs2 = await conn.readStream(S('stream/range.png'), { signal: ac.signal });
    const it = rs2.chunks[Symbol.asyncIterator]();
    await it.next();
    ac.abort();
    await it.next().catch(() => {});
    expect((await conn.stat(S('stream/range.png')))!.size).toBe(data.length);
  });

  test('08 unicode and awkward file names', async () => {
    const dir = S('names');
    const names: { label: string; name: string }[] = [
      { label: 'spaces', name: 'with  two spaces.md' },
      { label: 'emoji', name: 'emoji \u{1F600} note.md' },
      { label: 'NFC', name: 'caf\u00e9.md' },
      { label: '200 bytes', name: `${'n'.repeat(197)}.md` },
      { label: '240 bytes', name: `${'m'.repeat(237)}.md` },
      { label: 'dash and quote', name: "-dash's note.md" },
    ];
    if (!isLinux()) note(`08: NFD and NFC names are not distinct on ${uname}; the NFD cases ran only on Linux`);
    expect(Buffer.byteLength(names[3].name)).toBe(200);
    for (const { name } of names) {
      const rel = `${dir}/${name}`;
      await conn.write(rel, `content of ${name}`);
      expect((await conn.readText(rel)).text, name).toBe(`content of ${name}`);
      expect(await exists(`${P('names')}/${name}`), name).toBe(true);
    }
    const onDisk = await lsOf(P('names'));
    for (const { name } of names) expect(onDisk, name).toContain(name);
    expect(onDisk.filter((n) => n.startsWith('.')), 'no temporary files remain').toEqual([]);
    const listed = await conn.list(dir);
    const nfcPaths = listed.map((e) => e.path);
    for (const { name } of names) expect(nfcPaths, name).toContain(`${dir}/${name}`.normalize('NFC'));
    const all = (await conn.listAll()).filter((e) => e.path.startsWith(`${dir}/`));
    expect(all.length).toBe(names.length);

    if (isLinux()) {
      // An NFD-named file made on the server lists once under its NFC path and works through it.
      const nfdOnly = 'r\u00e9sum\u00e9 nfd.md'.normalize('NFD');
      const nfdPath = `${dir}/r\u00e9sum\u00e9 nfd.md`;
      await ok(`printf %s original > ${q(`${P('names')}/${nfdOnly}`)}`);
      expect((await conn.list(dir)).map((e) => e.path).filter((p) => p === nfdPath), 'listed once').toHaveLength(1);
      expect((await conn.listAll()).map((e) => e.path).filter((p) => p === nfdPath), 'listed once by listAll').toHaveLength(1);
      const read = await conn.readText(nfdPath);
      expect(read.text).toBe('original');
      expect(await conn.stat(nfdPath)).toEqual(read.stat);
      await conn.write(nfdPath, 'updated', { ifMatch: { mtime: read.stat.mtime, size: read.stat.size } });
      expect(await catOf(`${P('names')}/${nfdOnly}`)).toBe('updated');
      expect(await exists(`${P('names')}/${'r\u00e9sum\u00e9 nfd.md'}`), 'no NFC twin is created').toBe(false);
      await expectCode(conn.write(nfdPath, 'stale', { ifMatch: { mtime: 1, size: 1, hash: sha('nothing') } }), 'ECONFLICT');
      await conn.rename(nfdPath, `${dir}/renamed nfd.md`);
      expect(await exists(`${P('names')}/${nfdOnly}`)).toBe(false);
      expect(await catOf(`${P('names')}/renamed nfd.md`)).toBe('updated');
      await conn.remove(`${dir}/renamed nfd.md`);
      expect(await exists(`${P('names')}/renamed nfd.md`)).toBe(false);

      // With both spellings present the listing has one entry, and the NFC file is the one read.
      const nfcPath = `${dir}/caf\u00e9.md`;
      const nfdTwin = `${P('names')}/${'caf\u00e9.md'.normalize('NFD')}`;
      await ok(`printf %s 'nfd copy' > ${q(nfdTwin)}`);
      expect((await conn.list(dir)).map((e) => e.path).filter((p) => p === nfcPath), 'one entry for two spellings').toHaveLength(1);
      expect((await conn.listAll()).filter((e) => e.path.startsWith(`${dir}/`))).toHaveLength(names.length);
      expect((await conn.readText(nfcPath)).text).toBe('content of caf\u00e9.md');
      await ok(`rm ${q(nfdTwin)}`);
    }
    for (const { name } of names) await conn.remove(`${dir}/${name}`);
    expect(await lsOf(P('names'))).toEqual([]);
    expect(await conn.list(dir)).toEqual([]);
  });

  // ---- writing -------------------------------------------------------------------------------

  test('09 writes, ifMatch forms and conflicts', async () => {
    const f = S('w/note.md');
    const abs = P('w/note.md');
    const r1 = await conn.write(f, 'one');
    expect(r1.hash).toBe(sha('one'));
    expect(r1.stat.size).toBe(3);
    const read = await conn.readText(f);
    expect(read.text).toBe('one');
    expect(read.stat).toEqual(r1.stat);

    const r2 = await conn.write(f, 'two!', { ifMatch: { mtime: read.stat.mtime, size: read.stat.size, hash: sha('one') } });
    expect(r2.hash).toBe(sha('two!'));
    expect(await catOf(abs)).toBe('two!');

    // A change on the server fails the write that expects the old state.
    const stale: WriteMatch = { mtime: r2.stat.mtime, size: r2.stat.size, hash: r2.hash };
    await ok(`printf %s 'changed on the server' > ${q(abs)}`);
    await expectCode(conn.write(f, 'client edit', { ifMatch: stale }), 'ECONFLICT');
    expect(await catOf(abs)).toBe('changed on the server');
    await expectCode(conn.write(f, 'client edit', { ifMatch: { hash: sha('two!') } }), 'ECONFLICT');

    // Identical bytes succeed without a write, even against a stale expectation.
    const before = (await conn.stat(f))!;
    await sleep(30);
    const same = await conn.write(f, 'changed on the server', { ifMatch: stale });
    expect(same.hash).toBe(sha('changed on the server'));
    expect((await conn.stat(f))!.mtime).toBe(before.mtime);
    const inode = await ok(`stat -c %i ${q(abs)} 2>/dev/null || stat -f %i ${q(abs)}`);
    await conn.write(f, 'changed on the server', { ifMatch: { hash: sha('nothing') } });
    expect(await ok(`stat -c %i ${q(abs)} 2>/dev/null || stat -f %i ${q(abs)}`)).toBe(inode);

    // A file that was only touched passes through its hash.
    const cur = (await conn.stat(f))!;
    await ok(`touch -t 202001010000 ${q(abs)}`);
    const touched = await conn.write(f, 'after touch', { ifMatch: { mtime: cur.mtime, size: cur.size, hash: sha('changed on the server') } });
    expect(touched.hash).toBe(sha('after touch'));

    // Hash-only expectation.
    await conn.write(f, 'hash ok', { ifMatch: { hash: sha('after touch') } });
    await expectCode(conn.write(f, 'x', { ifMatch: { hash: sha('after touch') } }), 'ECONFLICT');
    await expectCode(conn.write(S('w/missing.md'), 'x', { ifMatch: { hash: sha('x') } }), 'ECONFLICT');
    await expectCode(conn.write(S('w/missing.md'), 'x', { ifMatch: { mtime: 1, size: 1 } }), 'ECONFLICT');
    expect(await exists(P('w/missing.md'))).toBe(false);

    // absent: an exclusive create.
    await expectCode(conn.write(f, 'taken', { ifMatch: { absent: true } }), 'ECONFLICT');
    expect(await catOf(abs)).toBe('hash ok');
    const created = await conn.write(S('w/fresh.md'), 'fresh', { ifMatch: { absent: true } });
    expect(created.hash).toBe(sha('fresh'));
    await expectCode(conn.write(S('w/fresh.md'), 'other', { ifMatch: { absent: true } }), 'ECONFLICT');
    // Same bytes under absent count as done, so a retry after a lost reply is safe.
    await conn.write(S('w/fresh.md'), 'fresh', { ifMatch: { absent: true } });
    expect(await lsOf(P('w'))).toEqual(['fresh.md', 'note.md']);
  });

  test('10 modes, symlinks and hard links', async () => {
    const dir = P('modes');
    await conn.write(S('modes/m.md'), 'mode test');
    // A new file follows the login umask of the server.
    const umask = parseInt(await ok('umask'), 8);
    expect(await modeOf(`${dir}/m.md`)).toBe((0o666 & ~umask).toString(8));
    await ok(`chmod 640 ${q(`${dir}/m.md`)}`);
    await conn.write(S('modes/m.md'), 'mode test, second write');
    expect(await modeOf(`${dir}/m.md`)).toBe('640');
    await ok(`chmod 4755 ${q(`${dir}/m.md`)} || chmod 755 ${q(`${dir}/m.md`)}`);
    await conn.write(S('modes/m.md'), 'third write');
    expect(await modeOf(`${dir}/m.md`)).toBe('755');

    // A symlinked note keeps its link: the bytes go to the real file when it is inside the vault.
    await conn.write(S('modes/real.md'), 'real v1');
    await ok(`ln -s real.md ${q(`${dir}/sym.md`)}`);
    await conn.write(S('modes/sym.md'), 'written through the link');
    expect((await server(`test -L ${q(`${dir}/sym.md`)}`)).code).toBe(0);
    expect(await catOf(`${dir}/real.md`)).toBe('written through the link');
    expect((await conn.readText(S('modes/sym.md'))).text).toBe('written through the link');
    // A link to a file outside the vault is refused and the target stays as it was.
    const outside = '/etc/passwd';
    const outsideHash = await sha256Of(outside);
    await ok(`ln -s ${outside} ${q(`${dir}/out.md`)}`);
    await expectCode(conn.write(S('modes/out.md'), 'overwrite'), 'EACCES');
    expect(await sha256Of(outside)).toBe(outsideHash);

    // A hard-linked file is replaced by rename, which breaks the link.
    await conn.write(S('modes/hard-a.md'), 'old text');
    await ok(`ln ${q(`${dir}/hard-a.md`)} ${q(`${dir}/hard-b.md`)}`);
    expect(await linksOf(`${dir}/hard-a.md`)).toBe('2');
    await conn.write(S('modes/hard-a.md'), 'new text');
    expect(await catOf(`${dir}/hard-a.md`)).toBe('new text');
    expect(await catOf(`${dir}/hard-b.md`)).toBe('old text');
    expect(await linksOf(`${dir}/hard-a.md`)).toBe('1');
    expect(await lsOf(dir)).toEqual(['hard-a.md', 'hard-b.md', 'm.md', 'out.md', 'real.md', 'sym.md']);
  });

  test('11 mkdir, rename, case-only rename and remove', async () => {
    await conn.mkdir(S('r/a/b/c'));
    expect(await exists(P('r/a/b/c'))).toBe(true);
    await conn.mkdir(S('r/a/b/c'));
    await conn.write(S('r/Note.md'), 'case');
    await conn.rename(S('r/Note.md'), S('r/note.md'));
    expect(await lsOf(P('r'))).toContain('note.md');
    expect(await lsOf(P('r'))).not.toContain('Note.md');
    expect((await conn.readText(S('r/note.md'))).text).toBe('case');
    await conn.write(S('r/other.md'), 'other');
    await expectCode(conn.rename(S('r/note.md'), S('r/other.md')), 'EEXIST');
    expect(await catOf(P('r/other.md'))).toBe('other');
    expect(await catOf(P('r/note.md'))).toBe('case');
    await expectCode(conn.rename(S('r/absent.md'), S('r/x.md')), 'ENOENT');
    await conn.write(S('r/a/b/deep.md'), 'deep');
    await conn.rename(S('r/a'), S('r/moved'));
    expect(await exists(P('r/a'))).toBe(false);
    expect(await catOf(P('r/moved/b/deep.md'))).toBe('deep');
    await conn.rename(S('r/note.md'), S('r/new-folder/inside/note.md'));
    expect(await catOf(P('r/new-folder/inside/note.md'))).toBe('case');
    await expectCode(conn.rename(S('r/moved'), S('r/moved/b/into-itself')), 'EINVAL');
    await conn.remove(S('r/other.md'));
    expect(await exists(P('r/other.md'))).toBe(false);
    // The doc names no rule for folders: remove deletes a non-empty folder recursively and ignores a missing path.
    await conn.remove(S('r/moved'));
    expect(await exists(P('r/moved'))).toBe(false);
    await conn.remove(S('r/never-existed'));
  });

  test('12 path escapes are refused', async () => {
    await expectCode(conn.readText('../x'), 'EACCES');
    await expectCode(conn.stat('../x'), 'EACCES');
    await expectCode(conn.write('../tessera-real-ssh-escape.md', 'x'), 'EACCES');
    await expectCode(conn.write(`${SUITE}/../../tessera-real-ssh-escape.md`, 'x'), 'EACCES');
    await expectCode(conn.mkdir('../tessera-real-ssh-escape'), 'EACCES');
    await expectCode(conn.remove('../x'), 'EACCES');
    await expectCode(conn.rename(S('nothing.md'), '../x'), 'EACCES');
    await expectCode(conn.readText('/etc/passwd'), 'EINVAL');
    await expectCode(conn.write('/tmp/tessera-real-ssh-escape.md', 'x'), 'EINVAL');
    await expectCode(conn.readText(`${SUITE}/a\0b`), 'EINVAL');
    expect(await exists(`${path.posix.dirname(ROOT)}/tessera-real-ssh-escape.md`)).toBe(false);

    await ok(`mkdir -p ${q(P('esc'))} && ln -s /etc ${q(P('esc/dir'))} && ln -s /etc/passwd ${q(P('esc/file'))}`);
    const passwd = await sha256Of('/etc/passwd');
    await expectCode(conn.readText(S('esc/dir/passwd')), 'EACCES');
    await expectCode(conn.readText(S('esc/file')), 'EACCES');
    await expectCode(conn.readBinary(S('esc/dir/passwd')), 'EACCES');
    await expectCode(conn.write(S('esc/dir/tessera-real-ssh-probe.txt'), 'x'), 'EACCES');
    await expectCode(conn.mkdir(S('esc/dir/tessera-real-ssh-probe')), 'EACCES');
    await expectCode(conn.stat(S('esc/dir/passwd')), 'EACCES');
    expect(await exists('/etc/tessera-real-ssh-probe.txt')).toBe(false);
    expect(await exists('/etc/tessera-real-ssh-probe')).toBe(false);
    // Removing the link itself is allowed and leaves its target alone.
    await conn.remove(S('esc/dir'));
    await conn.remove(S('esc/file'));
    expect(await exists(P('esc/dir'))).toBe(false);
    expect(await sha256Of('/etc/passwd')).toBe(passwd);
  });

  test('13 binary round trips and a cancelled write', async () => {
    const cases = [
      { label: '1 MiB', size: 1 << 20, file: 'big/one.png' },
      { label: '20 MiB', size: 20 << 20, file: 'big/twenty.png' },
    ];
    for (const { label, size, file } of cases) {
      const data = randomBytes(size);
      const want = sha(data);
      const [, wms] = await timed(() => conn.write(S(file), data));
      expect(await sha256Of(P(file))).toBe(want);
      const [got, rms] = await timed(() => conn.readBinary(S(file)));
      expect(sha(Buffer.from(got))).toBe(want);
      timings[`write ${label} binary (incompressible extension)`] = `${fmt(wms)} (${rate(size, wms)})`;
      timings[`read ${label} binary`] = `${fmt(rms)} (${rate(size, rms)})`;
    }
    // A compressible body takes the deflate path and must arrive intact.
    const text = Buffer.from('compressible line of text\n'.repeat(120_000));
    await conn.write(S('big/pattern.bin'), text);
    expect(await sha256Of(P('big/pattern.bin'))).toBe(sha(text));
    expect(sha(Buffer.from(await conn.readBinary(S('big/pattern.bin'))))).toBe(sha(text));

    // Cancel a write once the server has started its temporary file.
    const huge = randomBytes(200 << 20);
    const ac = new AbortController();
    const dir = P('cancel');
    await conn.mkdir(S('cancel'));
    const watch = server(`i=0; while [ $i -lt 1200 ]; do ls -A ${q(dir)} | grep -q tessera-tmp && echo seen && exit 0; sleep 0.05; i=$((i+1)); done; exit 1`);
    let finished = false;
    const write = conn.write(S('cancel/target.png'), huge, { signal: ac.signal }).then(
      () => {
        finished = true;
      },
      (e) => e as Error,
    );
    const seen = await watch;
    ac.abort();
    const failure = await write;
    expect(seen.code, 'the temporary file was never seen; the write finished before it could be cancelled').toBe(0);
    expect(finished).toBe(false);
    expect(failure).toBeInstanceOf(Error);
    expect(errorCode(failure)).toMatch(/^(ECANCELED|EDISCONNECTED)$/);
    await until(async () => !(await lsOf(dir)).some((n) => n.includes('tessera-tmp')), 20_000, 'temporary file removal');
    expect(await lsOf(dir)).toEqual([]);
    expect(conn.state).toBe('connected');
    await conn.ping();
  });

  test('14 200 small files with concurrency 16', async () => {
    const paths = Array.from({ length: 200 }, (_, i) => S(`many/f${String(i).padStart(3, '0')}.md`));
    const text = (i: number) => `file ${i} ${'x'.repeat(i)}\n`;
    let next = 0;
    const [, ms] = await timed(() =>
      Promise.all(
        Array.from({ length: 16 }, async () => {
          while (next < paths.length) {
            const i = next++;
            await conn.write(paths[i], text(i));
          }
        }),
      ),
    );
    timings['200 small writes, concurrency 16'] = fmt(ms);
    const listed = (await conn.listAll()).filter((e) => e.path.startsWith(`${SUITE}/many/`));
    expect(listed.map((e) => e.path).sort()).toEqual([...paths].sort());
    const read = await conn.readTextMany(paths);
    read.forEach((r, i) => expect(r?.text).toBe(text(i)));
    expect((await lsOf(P('many'))).length).toBe(200);
  });

  // ---- watching ------------------------------------------------------------------------------

  test('15 watching: create, modify, delete, rename, folders, a burst, status and rescan', async () => {
    await conn.mkdir(S('watch'));
    const w = await open(`${ROOT}/${SUITE}/watch`);
    const statuses: WatchStatusInfo[] = [];
    w.onWatchStatus((s) => statuses.push(s));
    const { events, has, off } = collect(w);
    await until(async () => (await w.serverInfo()).watch.state !== 'off', 15_000, 'watch start');
    const info = await w.serverInfo();
    expect(info.watch, JSON.stringify(info.watch)).toMatchObject({ state: 'ok' });
    expect([...statuses].every((s) => s.state === 'ok'), JSON.stringify(statuses)).toBe(true);
    const d = P('watch');

    await ok(`printf hello > ${q(`${d}/created.md`)}`);
    await until(() => !!has('create', 'created.md'), 5000, 'create event');
    expect(has('create', 'created.md')).toMatchObject({ stat: { type: 'file', size: 5 } });

    await ok(`printf 'hello again' > ${q(`${d}/created.md`)}`);
    await until(() => !!has('modify', 'created.md'), 5000, 'modify event');
    expect(has('modify', 'created.md')).toMatchObject({ stat: { size: 11 } });

    await ok(`mv ${q(`${d}/created.md`)} ${q(`${d}/renamed.md`)}`);
    await until(() => !!has('delete', 'created.md') && !!has('create', 'renamed.md'), 5000, 'rename events');

    await ok(`rm ${q(`${d}/renamed.md`)}`);
    await until(() => !!has('delete', 'renamed.md'), 5000, 'delete event');

    await ok(`mkdir -p ${q(`${d}/newdir/sub`)} && printf x > ${q(`${d}/newdir/sub/inside.md`)}`);
    await until(() => !!has('create', 'newdir') && !!has('create', 'newdir/sub/inside.md'), 5000, 'new folder with a file');
    await ok(`printf y > ${q(`${d}/newdir/sub/second.md`)}`);
    await until(() => !!has('create', 'newdir/sub/second.md'), 5000, 'file in a new folder');

    if (isLinux()) {
      // A folder with an NFD name made later reports its NFD-named file under NFC paths.
      const dirNfd = 'déjà'.normalize('NFD');
      const fileNfd = 'café.md'.normalize('NFD');
      const nfc = 'déjà/café.md';
      await ok(`mkdir ${q(`${d}/${dirNfd}`)} && printf a > ${q(`${d}/${dirNfd}/${fileNfd}`)}`);
      await until(() => !!has('create', nfc), 5000, 'file in a new NFD folder');
      await ok(`printf bb > ${q(`${d}/${dirNfd}/${fileNfd}`)}`);
      await until(() => !!has('modify', nfc), 5000, 'modify in an NFD folder');
      expect(events.filter((e) => e.type === 'delete' && e.path.startsWith('déjà'))).toEqual([]);
    }

    // A burst of 300 files in one folder, possibly delivered through the reconcile scan.
    await ok(`mkdir -p ${q(`${d}/burst`)} && i=0 && while [ $i -lt 300 ]; do printf %s "burst $i" > ${q(`${d}/burst/f`)}$i.md; i=$((i+1)); done`);
    const wanted = Array.from({ length: 300 }, (_, i) => `burst/f${i}.md`);
    await until(() => wanted.every((p) => events.some((e) => e.path === p && (e.type === 'create' || e.type === 'modify'))), 40_000, 'burst events');
    expect((await w.listAll()).filter((e) => e.path.startsWith('burst/') && e.stat.type === 'file')).toHaveLength(300);
    expect((await w.serverInfo()).watch.state, JSON.stringify(statuses)).toBe('ok');
    note(`15: watch statuses seen: ${JSON.stringify(statuses)}; burst delivered ${events.filter((e) => e.path.startsWith('burst/')).length} events for 300 files`);

    const latencies: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await server(`printf x > ${q(`${d}/lat${i}.md`)}; echo done`);
      await until(() => !!has('create', `lat${i}.md`), 5000, `latency event ${i}`);
      latencies.push(has('create', `lat${i}.md`)!.t - r.tOut);
      await sleep(100);
    }
    timings['event latency after a server-side change (median of 5)'] = `${fmt(median(latencies))} (measured from the helper's last output; includes the ssh return trip)`;
    off();

    // rescan() reports a change at once, even with the watcher switched off.
    await conn.mkdir(S('rescan'));
    const r = await open(`${ROOT}/${SUITE}/rescan`, { session: { watcher: false, reconcileMs: 600_000 } });
    const rc = collect(r);
    await ok(`printf x > ${q(P('rescan/by-rescan.md'))}`);
    await sleep(300);
    expect(rc.has('create', 'by-rescan.md')).toBeUndefined();
    await r.rescan();
    await until(() => !!rc.has('create', 'by-rescan.md'), 2000, 'rescan event');
    await ok(`rm ${q(P('rescan/by-rescan.md'))}`);
    await r.rescan();
    await until(() => !!rc.has('delete', 'by-rescan.md'), 2000, 'rescan delete event');
    r.close();
    w.close();
  });

  test('15b the vault folder moved away and back, and a folder moved with its contents', async () => {
    await conn.mkdir(S('gone/inner/deep'));
    await conn.write(S('gone/keep.md'), 'keep');
    await conn.write(S('gone/inner/deep/note.md'), 'note');
    const g = await open(`${ROOT}/${SUITE}/gone`);
    const statuses: WatchStatusInfo[] = [];
    g.onWatchStatus((s) => statuses.push(s));
    const { events, has, off } = collect(g);
    await until(async () => (await g.serverInfo()).watch.state !== 'off', 15_000, 'watch start');
    const d = P('gone');

    // A folder moved inside the vault: deletes for the old tree, creates for the new one.
    await ok(`mv ${q(`${d}/inner`)} ${q(`${d}/renamed`)}`);
    await until(() => !!has('delete', 'inner') && !!has('delete', 'inner/deep/note.md') && !!has('create', 'renamed') && !!has('create', 'renamed/deep') && !!has('create', 'renamed/deep/note.md'), 5000, 'folder move events');
    await ok(`rm -rf ${q(`${d}/renamed`)}`);
    await until(() => !!has('delete', 'renamed') && !!has('delete', 'renamed/deep') && !!has('delete', 'renamed/deep/note.md'), 5000, 'folder delete events');

    // The vault folder itself moved away: the status says missing, nothing is deleted and nothing is made again.
    events.length = 0;
    const tMoved = performance.now();
    await ok(`mv ${q(d)} ${q(`${d}-away`)}`);
    await until(() => statuses.some((s) => s.missing), 10_000, 'missing status');
    timings['vault folder reported missing after it was moved'] = fmt(performance.now() - tMoved);
    expect(statuses[statuses.length - 1]).toMatchObject({ state: 'failed', missing: true });
    expect(g.state).toBe('connected');
    await expectCode(g.listAll(), 'EDISCONNECTED');
    await expectCode(g.readText('keep.md'), 'EDISCONNECTED');
    await expectCode(g.write('keep.md', 'changed'), 'EDISCONNECTED');
    await expectCode(g.mkdir('made'), 'EDISCONNECTED');
    expect(events).toEqual([]);
    expect(await exists(d), 'the folder is never made again').toBe(false);
    expect(await catOf(`${d}-away/keep.md`)).toBe('keep');

    // Back, with a change made meanwhile.
    await ok(`printf new > ${q(`${d}-away/while-away.md`)} && mv ${q(`${d}-away`)} ${q(d)}`);
    await until(() => statuses[statuses.length - 1].state === 'ok' && !statuses[statuses.length - 1].missing, 10_000, 'status ok again');
    await until(() => !!has('create', 'while-away.md'), 10_000, 'catch-up event');
    expect(events.filter((e) => e.path === 'keep.md')).toEqual([]);
    expect((await g.readText('keep.md')).text).toBe('keep');
    await ok(`printf later > ${q(`${d}/later.md`)}`);
    await until(() => !!has('create', 'later.md'), 5000, 'watching after the return');
    off();
    g.close();
  });

  // ---- git -----------------------------------------------------------------------------------

  test('16 git on a repository inside the vault', async () => {
    await conn.mkdir(S('repo'));
    const dir = P('repo');
    const g = await open(`${ROOT}/${SUITE}/repo`, { session: { gitPollMs: 1000 } });
    const gitChanges: number[] = [];
    let info = await g.git<{ gitAvailable: boolean; root: string | null; prefix: string }>('repoInfo');
    expect(info.gitAvailable).toBe(true);
    // A parent of the vault root may already be a repository, so only a repository of its own counts here.
    info = await g.git('init');
    expect(info.root).toBe(await ok(`cd ${q(dir)} && pwd -P`));
    expect(info.prefix).toBe('');
    await ok(`cd ${q(dir)} && git config user.name 'Tessera Test' && git config user.email 'test@example.invalid' && git config commit.gpgsign false`);

    await g.write('a.md', 'first\n');
    let st = await g.git<{ branch: string | null; head: string | null; files: { path: string; index: string; worktree: string; untracked: boolean }[] }>('status');
    expect(st.files).toMatchObject([{ path: 'a.md', untracked: true }]);
    await g.git('stage', [['a.md']]);
    const first = await g.git<{ hash: string }>('commit', [{ message: 'first commit' }]);
    st = await g.git('status');
    expect(st.files).toEqual([]);
    expect(st.head).toBe(first.hash);
    const mainBranch = st.branch!;
    expect(await ok(`git -C ${q(dir)} rev-parse HEAD`)).toBe(first.hash);

    await g.write('a.md', 'first\nsecond\n');
    st = await g.git('status');
    expect(st.files).toMatchObject([{ path: 'a.md', worktree: 'M', untracked: false }]);
    const diff = await g.git<{ patch: string }>('diff', [{ kind: 'worktree' }]);
    expect(diff.patch).toContain('+second');
    await g.git('stage', [['a.md']]);
    expect((await g.git<{ patch: string }>('diff', [{ kind: 'staged' }])).patch).toContain('+second');
    await g.git('commit', [{ message: 'second commit' }]);
    const log = await g.git<{ subject: string; authorName: string }[]>('log', [{}]);
    expect(log.map((c) => c.subject)).toEqual(['second commit', 'first commit']);
    expect(log[0].authorName).toBe('Tessera Test');
    const details = await g.git<{ files: { path: string }[] }>('commitDetails', ['HEAD']);
    expect(details.files.map((f) => f.path)).toEqual(['a.md']);

    await g.git('createBranch', ['feature', { checkout: true }]);
    expect((await g.git<{ branch: string }>('status')).branch).toBe('feature');
    expect((await g.git<{ name: string; current: boolean }[]>('branches')).filter((b) => b.current).map((b) => b.name)).toEqual(['feature']);
    await g.git('checkout', [mainBranch]);
    expect((await g.git<{ branch: string }>('status')).branch).toBe(mainBranch);

    await g.write('a.md', 'first\nsecond\nthird, stashed\n');
    await g.git('stashPush', [{ message: 'work in progress' }]);
    expect((await g.git<{ files: unknown[] }>('status')).files).toEqual([]);
    const stashes = await g.git<{ index: number; message: string }[]>('stashes');
    expect(stashes).toHaveLength(1);
    expect(stashes[0].message).toContain('work in progress');
    await g.git('stashPop', [0]);
    expect((await g.git<{ files: unknown[] }>('status')).files).toHaveLength(1);
    expect(await g.git<unknown[]>('stashes')).toEqual([]);
    await g.git('commit', [{ message: 'third commit', all: true }]);

    // A commit made on the server with plain git reaches the client as a Git change event.
    g.onGitChange(() => gitChanges.push(performance.now()));
    await sleep(3000);
    const t0 = performance.now();
    gitChanges.length = 0;
    const made = await ok(`cd ${q(dir)} && git commit --allow-empty -q -m 'from the server' && git rev-parse HEAD`);
    await until(() => gitChanges.some((t) => t > t0), 20_000, 'git change event');
    expect((await g.git<{ head: string }>('status')).head).toBe(made);

    // Worktree writes are refused, and nothing is created.
    const wt = `${path.posix.dirname(dir)}/tessera-real-ssh-worktree`;
    await expectCode(g.git('worktreeAdd', [{ path: wt, newBranch: 'wt' }]), 'ENOTSUP');
    await expectCode(g.git('worktreeRemove', [wt]), 'ENOTSUP');
    await expectCode(g.git('worktreePrune'), 'ENOTSUP');
    await expectCode(g.git('worktreeRepair'), 'ENOTSUP');
    expect(await exists(wt)).toBe(false);
    expect((await g.git<{ current: boolean }[]>('worktrees')).length).toBeGreaterThanOrEqual(1);
    g.close();
  });

  // ---- resilience ----------------------------------------------------------------------------

  test('17 a lost connection reconnects by itself', async () => {
    await conn.mkdir(S('resilience'));
    const link = makeLink();
    const c = await open(`${ROOT}/${SUITE}/resilience`, { backoffMs: [300, 300, 300, 500], pingIntervalMs: 2000 }, link);
    const states: ConnectionState[] = [];
    c.onState((s) => states.push(s));
    let reconnected = 0;
    c.onReconnected(() => reconnected++);
    await c.write('before.md', 'before');

    // Only the connection's own ssh child dies; the next attempt may start at once.
    expect(link.children).toHaveLength(1);
    link.killAll();
    await until(() => states.includes('offline'), 10_000, 'offline after kill');
    await until(() => c.state === 'connected' && reconnected === 1, 60_000, 'reconnect after kill');
    expect(states.slice(0, 2)).toEqual(['offline', 'connected']);
    expect((await c.readText('before.md')).text).toBe('before');

    // A longer outage: calls fail at once with EDISCONNECTED and the connection returns when the link does.
    link.down();
    await until(() => c.state === 'offline', 10_000, 'offline after down');
    await expectCode(c.readText('before.md'), 'EDISCONNECTED');
    await expectCode(c.write('during.md', 'x'), 'EDISCONNECTED');
    await expectCode(c.listAll(), 'EDISCONNECTED');
    await expectCode(c.ping(), 'EDISCONNECTED');
    await sleep(1500);
    expect(c.state).toBe('offline');
    expect(c.lastError?.kind).toBe('refused');
    link.up();
    await until(() => c.state === 'connected' && reconnected === 2, 60_000, 'reconnect after outage');
    await c.write('after.md', 'after');
    expect((await c.readText('after.md')).text).toBe('after');
    expect(await catOf(P('resilience/after.md'))).toBe('after');
    expect(await exists(P('resilience/during.md'))).toBe(false);
    c.close();
  });

  test('18 RemoteVaults: cache, offline reads, queued config writes and two windows', async () => {
    await conn.mkdir(S('mgr'));
    await conn.write(S('mgr/n.md'), 'alpha');
    const link = makeLink();
    const cacheDir = tempDir('tessera-real-ssh-cache-');
    scratch.push(cacheDir);
    const sent: { win: number; channel: string }[] = [];
    const A = 1;
    const B = 2;
    const m = new RemoteVaults({
      cacheDir,
      bundlePath,
      appVersion: 'real-ssh-test',
      vault: (id) => (id === ID ? { id, host: HOST, path: P('mgr'), nodePath: NODE } : null),
      send: (win, channel) => sent.push({ win, channel }),
      spawn: link.spawn,
      connectionOptions: { backoffMs: [300, 300, 600], connectTimeoutMs: 90_000 },
      persistDelayMs: 10,
      firstRetryMs: 300,
    });
    try {
      const listing = await m.listAll(A, ID);
      expect(listing.map((e) => e.path)).toContain('n.md');
      expect(m.status(ID)).toMatchObject({ state: 'connected', pending: 0 });
      expect(await m.readText(A, ID, 'n.md')).toBe('alpha');
      await m.flush(ID);

      link.down();
      await until(() => m.status(ID).state !== 'connected', 15_000, 'manager offline');
      expect(await m.readText(A, ID, 'n.md')).toBe('alpha');
      await expectCode(m.writeText(A, ID, 'n.md', 'offline edit'), 'EDISCONNECTED');
      const cfg = '.tessera/real_ssh_config.json';
      const st = await m.writeText(A, ID, cfg, '{"queued":true}');
      expect(st.size).toBe(15);
      expect(m.status(ID).pending).toBe(1);
      expect(await m.readText(A, ID, cfg)).toBe('{"queued":true}');
      expect(await exists(P('mgr/.tessera/real_ssh_config.json'))).toBe(false);

      link.up();
      m.reconnectAll();
      await until(() => m.status(ID).state === 'connected', 60_000, 'manager online');
      await until(() => m.status(ID).pending === 0, 30_000, 'queued config write flushed');
      expect(await catOf(P('mgr/.tessera/real_ssh_config.json'))).toBe('{"queued":true}');
      expect(await m.readText(A, ID, 'n.md')).toBe('alpha');

      // Two windows: B's write makes A's implicit record stale.
      expect(await m.readText(A, ID, 'n.md')).toBe('alpha');
      await m.writeText(B, ID, 'n.md', 'from B');
      expect(await catOf(P('mgr/n.md'))).toBe('from B');
      await expectCode(m.writeText(A, ID, 'n.md', 'stale edit from A'), 'ECONFLICT');
      expect(await catOf(P('mgr/n.md'))).toBe('from B');
      expect(await m.readText(A, ID, 'n.md')).toBe('from B');
      await m.writeText(A, ID, 'n.md', 'merged by A');
      expect(await catOf(P('mgr/n.md'))).toBe('merged by A');
    } finally {
      m.closeAll();
    }
  });

  test('19 two independent connections to one root', async () => {
    await conn.mkdir(S('two'));
    const a = await open(`${ROOT}/${SUITE}/two`);
    const b = await open(`${ROOT}/${SUITE}/two`);
    const ea = collect(a);
    const eb = collect(b);
    await until(async () => (await a.serverInfo()).watch.state === 'ok' && (await b.serverInfo()).watch.state === 'ok', 15_000, 'both watching');
    expect((await a.serverInfo()).pid).not.toBe((await b.serverInfo()).pid);
    await a.write('from-a.md', 'a was here');
    await until(() => !!eb.has('create', 'from-a.md'), 5000, 'event on B for a write on A');
    await b.write('from-b.md', 'b was here');
    await until(() => !!ea.has('create', 'from-b.md'), 5000, 'event on A for a write on B');
    expect((await b.readText('from-a.md')).text).toBe('a was here');
    expect((await a.readText('from-b.md')).text).toBe('b was here');
    a.close();
    expect((await b.readText('from-a.md')).text).toBe('a was here');
    b.close();
  });

  test('20 an idle connection stays up for 45 s (keepalive)', async () => {
    const c = await open(`${ROOT}/${SUITE}`);
    const states: ConnectionState[] = [];
    c.onState((s) => states.push(s));
    await sleep(45_000);
    expect(states).toEqual([]);
    expect(c.state).toBe('connected');
    expect(await c.ping()).toBeGreaterThan(0);
    expect(Array.isArray(await c.list(''))).toBe(true);
    c.close();
  }, 120_000);

  test('21 ping latency', async () => {
    const times: number[] = [];
    for (let i = 0; i < 20; i++) times.push(await conn.ping());
    timings['ping (median of 20)'] = fmt(median(times));
    expect(median(times)).toBeGreaterThan(0);
  });

  // ---- cleanup and process check -------------------------------------------------------------

  test('22 cleanup through the product API, then close and check for leftover servers', async () => {
    await conn.remove(SUITE);
    expect(await exists(P())).toBe(false);
    expect((await conn.listAll()).filter((e) => e.path.startsWith(SUITE))).toEqual([]);
    expect(await exists(ROOT)).toBe(true);

    for (const c of opened.splice(0)) c.close();
    const pattern = q(`[t]essera-server/${bundle.hash}/`);
    let own = '';
    try {
      await until(async () => ((own = await ok(`pgrep -f ${pattern} | wc -l`)).trim() === '0'), 20_000, 'servers of this suite to exit');
    } catch {
      // Reported below.
    }
    const all = await ok(`pgrep -f ${q('[t]essera-server/')} | wc -l`).catch(() => 'n/a');
    const line = `tessera-server processes of this bundle after close: ${own.trim() || 'n/a'} (before: ${serverCountBefore.own}); all bundles: ${all.trim()} (before: ${serverCountBefore.all})`;
    note(line);
    if (serverCountBefore.own.trim() === '0') expect(own.trim(), line).toBe('0');
  });
});
