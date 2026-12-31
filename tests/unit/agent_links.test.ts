// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAgentIpc } from '../../electron/agent/ipc';
import { realPaths, symlinks } from '../../electron/agent/links';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/nowhere', on: () => {} } }));
const shellEnv = vi.hoisted(() => ({ PATH: '' }));
// The real one runs the login shell of whoever runs the tests.
vi.mock('../../electron/agent/env', async (original) => ({ ...(await original<object>()), userEnv: async () => ({ ...shellEnv }) }));

let tmp: string;
let root: string;
const file = (rel: string) => path.join(root, rel);
const link = (rel: string, target: string) => fs.symlinkSync(target, file(rel));

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-links-')));
  root = path.join(tmp, 'vault');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.writeFileSync(file('sub/a.md'), 'a');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('realPaths', () => {
  it('follows links, also above files that do not exist yet', async () => {
    link('to-sub', file('sub'));
    link('dangling', path.join(tmp, 'nothing'));
    expect(await realPaths([
      file('to-sub/a.md'), file('to-sub/new/b.md'), file('new.md'), file('dangling'), file('dangling/x'), file('sub/a.md/x'), `${root}/no/../sub`,
    ])).toEqual([file('sub/a.md'), file('sub/new/b.md'), file('new.md'), null, null, null, null]);
  });
});

describe('symlinks', () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(tmp, 'out.md'), 'o');
    for (const dir of ['.git', 'sub/.trash']) {
      fs.mkdirSync(file(dir));
      link(`${dir}/hidden`, tmp);
    }
    link('in', file('sub/a.md'));
    link('sub/out', path.join(tmp, 'out.md'));
    link('sub/broken', 'nothing');
    link('loop', root);
  });

  it('lists every link with its target inside the vault or null', async () => {
    const alias = path.join(tmp, 'alias');
    fs.symlinkSync(root, alias);
    expect((await symlinks(alias)).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'in', target: 'sub/a.md' },
      { path: 'loop', target: '' },
      { path: 'sub/broken', target: null },
      { path: 'sub/out', target: null },
    ]);
  });

  it.skipIf(process.getuid?.() === 0)('fails when a folder cannot be listed', async () => {
    fs.mkdirSync(file('node_modules'));
    link('node_modules/out', tmp);
    expect((await symlinks(root)).map((l) => l.path)).toContain('node_modules/out');
    fs.chmodSync(file('node_modules'), 0o000);
    try {
      await expect(symlinks(root)).rejects.toThrow('EACCES');
    } finally {
      fs.chmodSync(file('node_modules'), 0o755);
    }
  });

  it('gives no partial list past its limits', async () => {
    await expect(symlinks(root, { links: 2, entries: 100 })).rejects.toThrow('too many');
    await expect(symlinks(root, { links: 100, entries: 0 })).rejects.toThrow('too many');
  });
});

describe('agent IPC', () => {
  const setup = (dir: string | null) => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    registerAgentIpc({
      handle: (channel, fn) => void handlers.set(channel, fn as unknown as (...args: unknown[]) => unknown),
      on: () => {},
      vaultRoot: () => dir,
      vaultRoots: () => [root],
      watchers: new Map(),
    });
    const call = (channel: string, ...args: unknown[]) => Promise.resolve(handlers.get(channel)!({}, ...args));
    return Object.assign(call, { start: (sender: object, ...args: unknown[]) => Promise.resolve(handlers.get('agent:start')!({ sender }, ...args)) });
  };

  it('serves real paths and links for local vaults only', async () => {
    link('in', file('sub/a.md'));
    expect(await setup(root)('agent:real-paths', 'v', [file('in')])).toEqual([file('sub/a.md')]);
    expect(await setup(root)('agent:symlinks', 'v')).toEqual([{ path: 'in', target: 'sub/a.md' }]);
    for (const bad of ['x', ['rel'], [`/${'x'.repeat(4096)}`], ['/a\0'], Array(201).fill('/a')]) {
      await expect(setup(root)('agent:real-paths', 'v', bad)).rejects.toThrow(TypeError);
    }
    await expect(setup(null)('agent:real-paths', 'v', ['/a'])).rejects.toThrow('remote');
    await expect(setup(null)('agent:symlinks', 'v')).rejects.toThrow('remote');
  });

  it('validates what a checkpoint is told to leave out', async () => {
    for (const bad of ['a', ['/a'], ['a/../b'], Array(501).fill('a')]) {
      await expect(setup(root)('agent:checkpoint-snapshot', 'v', bad)).rejects.toThrow(TypeError);
    }
  });

  it('does not start a CLI from inside a vault, even one found on PATH', async () => {
    fs.writeFileSync(file('claude'), '#!/bin/sh\n', { mode: 0o755 });
    shellEnv.PATH = root;
    const handlers = setup(root);
    const sender = { id: 1, on: () => {}, once: () => {}, isDestroyed: () => false, send: () => {} };
    const opts = { vaultId: 'v', exclude: [], allowShell: false, allowWeb: false, readOnly: false, sandboxShell: false, systemPrompt: '' };
    await expect(handlers.start(sender, 1, opts)).rejects.toThrow('inside a vault');
  });
});
