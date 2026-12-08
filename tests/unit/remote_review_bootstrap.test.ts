import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { BootstrapError, buildRemoteCommand, loadBundle, MARK, readPreamble } from '../../electron/remote/bootstrap';
import type { RemoteConnection, SpawnFn } from '../../electron/remote/connection';
import { buildServerBundle, connect, localSpawn, makeHome, nodePath, tempDir } from './remote_testkit';

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

describe('the generated command', () => {
  it('has no history-expansion character in any variant', () => {
    const base = { bundleHash: 'a'.repeat(64), bundleSize: 1234 };
    for (const o of [base, { ...base, nodePath: '/opt/node/bin/node' }, { ...base, reinstall: true }]) expect(buildRemoteCommand(o)).not.toContain('!');
  });

  for (const shell of ['/bin/tcsh', '/bin/csh']) {
    it.skipIf(!fs.existsSync(shell))(`installs and starts the server under ${shell} as the login shell`, async () => {
      const home = makeHome();
      const c = await connect(null, home, { spawn: localSpawn({ env: home.env, shell }) });
      closers.push(() => c.close());
      expect((await c.serverInfo()).mode).toBe('browse');
      expect(fs.readdirSync(path.join(home.state, 'tessera-server')).some((n) => /^[0-9a-f]{64}$/.test(n))).toBe(true);
    });
  }
});

describe('readPreamble', () => {
  it('sends the bundle once and fails the start on a second NEED', async () => {
    const bundle = await loadBundle(await buildServerBundle());
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const sent: Buffer[] = [];
    stdin.on('data', (b: Buffer) => sent.push(b));
    const p = readPreamble(stdout, stdin, bundle);
    const need = `\n${MARK}NEED ${bundle.hash} ${bundle.data.length}\n`;
    stdout.write(need);
    await new Promise((r) => setTimeout(r, 20));
    stdout.write(need);
    const err = await p.then(() => null, (e) => e);
    expect(err).toBeInstanceOf(BootstrapError);
    expect(err.kind).toBe('unexpected');
    await new Promise((r) => setTimeout(r, 20));
    expect(Buffer.concat(sent).length).toBe(bundle.data.length);
  });
});

describe('what the install leaves behind', () => {
  const withUmask022 = (inner: SpawnFn): SpawnFn =>
    ((cmd: string, args: string[]) => inner(cmd, [...args.slice(0, -1), `umask 022; ${args[args.length - 1]}`])) as SpawnFn;

  it('keeps the login umask for the server on the installing run and on a later run', async () => {
    const home = makeHome();
    const root = tempDir('tessera-review-umask-');
    const modes: number[] = [];
    for (const name of ['first.md', 'second.md']) {
      const c: RemoteConnection = await connect(root, home, { spawn: withUmask022(localSpawn({ env: home.env })) });
      await c.write(name, 'text');
      c.close();
      modes.push(fs.statSync(path.join(root, name)).mode & 0o777);
    }
    expect(modes).toEqual([0o644, 0o644]);
  });

  it('makes the state folder private, also when it already exists with a wider mode', async () => {
    const home = makeHome();
    fs.mkdirSync(path.join(home.state, 'tessera-server'), { recursive: true, mode: 0o755 });
    fs.chmodSync(path.join(home.state, 'tessera-server'), 0o755);
    const c = await connect(null, home, { spawn: withUmask022(localSpawn({ env: home.env })), nodePath });
    c.close();
    expect(fs.statSync(path.join(home.state, 'tessera-server')).mode & 0o777).toBe(0o700);
  });
});
