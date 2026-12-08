import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { BootstrapError, loadBundle, MARK, MAX_PREAMBLE_BYTES, MAX_PREAMBLE_LINES, readPreamble, type Bundle } from '../../electron/remote/bootstrap';
import { RemoteStartError, type SpawnFn } from '../../electron/remote/connection';
import { buildServerBundle, connect, localSpawn, makeHome, tempDir } from './remote_testkit';

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

const bundleDirs = (state: string) => fs.readdirSync(path.join(state, 'tessera-server')).filter((n) => /^[0-9a-f]{64}$/.test(n));

describe('the exact remote command under real login shells', () => {
  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    it.skipIf(!fs.existsSync(shell))(`installs and starts under ${shell}, then starts again without an upload`, async () => {
      const home = makeHome();
      const first = await connect(null, home, { spawn: localSpawn({ env: home.env, shell }) });
      expect((await first.serverInfo()).mode).toBe('browse');
      first.close();
      const [dir] = bundleDirs(home.state);
      expect(dir).toBeDefined();
      const installed = path.join(home.state, 'tessera-server', dir, 'tessera-server.mjs');
      const mtime = fs.statSync(installed).mtimeMs;
      const second = await connect(null, home, { spawn: localSpawn({ env: home.env, shell }) });
      closers.push(() => second.close());
      expect((await second.serverInfo()).mode).toBe('browse');
      expect(bundleDirs(home.state)).toEqual([dir]);
      expect(fs.statSync(installed).mtimeMs).toBe(mtime);
    });
  }
});

/** Stdout text real hosts print before the bootstrap: a banner, an rc file line, a blank line and color codes. */
const JUNK = 'Welcome to Ubuntu 24.04 LTS (GNU/Linux 6.8.0-45-generic x86_64)\nloaded ~/.bashrc\n\n\x1b[1;32mhappy hacking\x1b[0m\n';

/** Prints `junk` before the remote command, as a login shell's startup files would. */
function junkSpawn(env: NodeJS.ProcessEnv, junk: string | Buffer): SpawnFn {
  const file = path.join(tempDir('tessera-junk-'), 'junk');
  fs.writeFileSync(file, junk);
  return ((_cmd: string, args: string[]) => spawn('sh', ['-c', `cat '${file}'; ${args[args.length - 1]}`], { env, stdio: ['pipe', 'pipe', 'pipe'] })) as unknown as SpawnFn;
}

describe('readPreamble with text before the first marker', () => {
  let bundle: Bundle;
  const run = async (chunks: (string | Buffer)[]) => {
    bundle ??= await loadBundle(await buildServerBundle());
    const stdout = new PassThrough();
    const p = readPreamble(stdout, new PassThrough(), bundle);
    for (const c of chunks) stdout.write(c);
    const rest = await p;
    // Bytes in later chunks stay in the paused stream for the frame reader.
    const later = (stdout.read() as Buffer | null) ?? Buffer.alloc(0);
    return Buffer.concat([rest, later]);
  };

  it('skips banner, rc, blank and ANSI lines and hands over exactly the bytes after the EXEC line', async () => {
    // Frame bytes can hold newlines and the marker text; none of it may be read as a bootstrap line.
    const frames = Buffer.from([0, 0, 0, 10, 1, 0, 0x0a, 0x0d, ...Buffer.from(`${MARK}EXEC\n`), 0xff]);
    const rest = await run([JUNK, `\n${MARK}EXEC\n`, frames]);
    expect(rest.equals(frames)).toBe(true);
  });

  it('hands over frame bytes that arrive in the same chunk as the EXEC line', async () => {
    const frames = Buffer.from([0, 0, 0, 2, 9, 0, 0x0a]);
    const rest = await run([Buffer.concat([Buffer.from(`${JUNK}\n${MARK}EXEC\n`), frames])]);
    expect(rest.equals(frames)).toBe(true);
  });

  it(`fails with the first junk lines past ${MAX_PREAMBLE_LINES} lines`, async () => {
    const lines = Array.from({ length: MAX_PREAMBLE_LINES + 1 }, (_, i) => `motd line ${i}`);
    const err = await run([lines.join('\n') + '\n', `\n${MARK}EXEC\n`]).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(BootstrapError);
    expect((err as BootstrapError).kind).toBe('preamble-too-long');
    expect((err as BootstrapError).detail).toContain('motd line 0');
    expect((err as BootstrapError).detail).toContain('motd line 1');
  });

  it('accepts junk just under the line bound', async () => {
    const lines = Array.from({ length: MAX_PREAMBLE_LINES - 1 }, (_, i) => `motd line ${i}`);
    const rest = await run([lines.join('\n') + '\n', `${MARK}EXEC\n`]);
    expect(rest.length).toBe(0);
  });

  it('fails on one endless line past the byte bound', async () => {
    const err = await run(['x'.repeat(MAX_PREAMBLE_BYTES + 1)]).then(() => null, (e: unknown) => e);
    expect((err as BootstrapError).kind).toBe('preamble-too-long');
    expect((err as BootstrapError).detail).toContain('xxxx');
  });
});

describe('a start behind startup-file output', () => {
  it('succeeds behind typical junk', async () => {
    const home = makeHome();
    const c = await connect(null, home, { spawn: junkSpawn(home.env, JUNK) });
    closers.push(() => c.close());
    expect((await c.serverInfo()).mode).toBe('browse');
  });

  it('fails as a protocol error that shows the junk when there is too much of it', async () => {
    const home = makeHome();
    const junk = `${JUNK}${Array.from({ length: MAX_PREAMBLE_LINES }, (_, i) => `fortune ${i}`).join('\n')}\n`;
    const err = await connect(null, home, { spawn: junkSpawn(home.env, junk) }).then((c) => (c.close(), null), (e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteStartError);
    expect((err as RemoteStartError).kind).toBe('protocol');
    expect((err as RemoteStartError).message).toContain('Welcome to Ubuntu');
  });
});
