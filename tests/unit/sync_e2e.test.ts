import { execFileSync } from 'node:child_process';
import nodeFs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryFS } from '../../src/core/fs/memory';
import { SyncEngine, SyncError, writeSyncConfig } from '../../src/core/sync/engine';
import { loadGit } from '../../src/core/sync/gitApi';
import { isConflictCopy } from '../../src/core/sync/paths';
import { config, gitAvailable, makeBareRemote, makeDevice, TOKEN, type BareRemote, type Device } from './sync_testkit';

const remotes: BareRemote[] = [];
afterEach(() => remotes.splice(0).forEach((r) => r.cleanup()));
const remote = () => {
  const r = makeBareRemote();
  remotes.push(r);
  return r;
};

/** Mac creates the vault and pushes it; Phone clones it. */
async function pair(files: Record<string, string>): Promise<{ r: BareRemote; mac: Device; phone: Device }> {
  const r = remote();
  const mac = await makeDevice('Mac', r, files);
  await mac.engine.sync();
  const phone = await makeDevice('Phone', r);
  await phone.engine.sync();
  return { r, mac, phone };
}

function conflictFiles(files: Record<string, string>): string[] {
  return Object.keys(files).filter(isConflictCopy);
}

describe.skipIf(!gitAvailable())('sync between two devices through a real git smart-HTTP remote', () => {
  it('initializes an empty remote and clones into an empty vault', async () => {
    const r = remote();
    const mac = await makeDevice('Mac', r, { 'Welcome.md': '# Hello\n', 'Folder/Note.md': 'one\ntwo\n' });
    const res = await mac.engine.sync();
    expect(res.pushed).toBe(true);
    expect(res.committed).toBe(2);
    expect(r.git('log', '--format=%s', 'main').trim()).toBe('Mac: 2 files changed');
    const phone = await makeDevice('Phone', r);
    const res2 = await phone.engine.sync();
    expect(res2.fastForward).toBe(true);
    expect(await phone.files()).toEqual({ 'Welcome.md': '# Hello\n', 'Folder/Note.md': 'one\ntwo\n' });
    expect(phone.events.sort()).toEqual(['create:Folder/Note.md', 'create:Welcome.md']);
    expect(r.requests.every((q) => q.authorized)).toBe(true);
  });

  it('a second sync with no changes commits and transfers nothing new', async () => {
    const { r, mac } = await pair({ 'a.md': 'a\n' });
    const before = r.git('rev-parse', 'main').trim();
    const res = await mac.engine.sync();
    expect(res.committed).toBe(0);
    expect(res.changedPaths).toEqual([]);
    expect(r.git('rev-parse', 'main').trim()).toBe(before);
  });

  it('merges edits to different notes made on both devices', async () => {
    const { r, mac, phone } = await pair({ 'a.md': 'a\n', 'b.md': 'b\n' });
    await mac.write('a.md', 'a from mac\n');
    await phone.write('b.md', 'b from phone\n');
    await mac.engine.sync();
    const res = await phone.engine.sync();
    expect(res.merged).toBe(true);
    expect(res.conflicts).toEqual([]);
    await mac.engine.sync();
    const expected = { 'a.md': 'a from mac\n', 'b.md': 'b from phone\n' };
    expect(await mac.files()).toEqual(expected);
    expect(await phone.files()).toEqual(expected);
    expect(r.git('log', '-1', '--format=%P', 'main').trim().split(' ')).toHaveLength(2);
    execFileSync('git', ['-C', r.repo, 'fsck', '--strict', '--no-dangling']);
  });

  it('merges concurrent edits to different lines of the same note', async () => {
    const note = 'line 1\nline 2\nline 3\nline 4\nline 5\n';
    const { mac, phone } = await pair({ 'Note.md': note });
    await mac.write('Note.md', note.replace('line 1', 'line 1 (mac)'));
    await phone.write('Note.md', note.replace('line 5', 'line 5 (phone)'));
    await mac.engine.sync();
    const res = await phone.engine.sync();
    expect(res.conflicts).toEqual([]);
    await mac.engine.sync();
    const merged = 'line 1 (mac)\nline 2\nline 3\nline 4\nline 5 (phone)\n';
    expect(await phone.read('Note.md')).toBe(merged);
    expect(await mac.read('Note.md')).toBe(merged);
    expect(mac.events).toContain('modify:Note.md');
  });

  it('keeps both versions when the same lines changed on both devices, without conflict markers', async () => {
    const { mac, phone } = await pair({ 'Note.md': 'title\nshared line\nend\n' });
    await mac.write('Note.md', 'title\nmac wrote this\nend\n');
    await phone.write('Note.md', 'title\nphone wrote this\nend\n');
    await mac.engine.sync();
    const res = await phone.engine.sync();
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].from).toBe('Mac');
    expect(res.conflicts[0].copy).toMatch(/^Note \(conflict from Mac \d{4}-\d{2}-\d{2} \d{4}\)\.md$/);
    await mac.engine.sync();
    for (const d of [mac, phone]) {
      const files = await d.files();
      expect(files['Note.md']).toBe('title\nphone wrote this\nend\n');
      expect(files[res.conflicts[0].copy]).toBe('title\nmac wrote this\nend\n');
      for (const text of Object.values(files)) expect(text).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);
    }
  });

  it('keeps an edited note that the other device deleted, in both directions', async () => {
    const { mac, phone } = await pair({ 'keep-a.md': 'a\n', 'keep-b.md': 'b\n' });
    await mac.fs.remove('keep-a.md');
    await phone.write('keep-a.md', 'a edited on phone\n');
    await phone.fs.remove('keep-b.md');
    await mac.write('keep-b.md', 'b edited on mac\n');
    await mac.engine.sync();
    await phone.engine.sync();
    await mac.engine.sync();
    for (const d of [mac, phone]) {
      expect(await d.read('keep-a.md')).toBe('a edited on phone\n');
      expect(await d.read('keep-b.md')).toBe('b edited on mac\n');
    }
  });

  it('propagates deletes and removes folders that became empty', async () => {
    const { mac, phone } = await pair({ 'Old/gone.md': 'x\n', 'stay.md': 's\n' });
    await mac.fs.remove('Old');
    await mac.engine.sync();
    await phone.engine.sync();
    expect(await phone.fs.stat('Old/gone.md')).toBeNull();
    expect(await phone.fs.stat('Old')).toBeNull();
    expect(phone.events).toEqual(expect.arrayContaining(['delete:Old/gone.md', 'delete:Old']));
  });

  it('carries an edit across a rename made on the other device', async () => {
    const { mac, phone } = await pair({ 'Draft.md': 'para 1\npara 2\n' });
    await mac.fs.rename('Draft.md', 'Projects/Final.md');
    await phone.write('Draft.md', 'para 1\npara 2\nadded on phone\n');
    await mac.engine.sync();
    await phone.engine.sync();
    await mac.engine.sync();
    for (const d of [mac, phone]) {
      const files = await d.files();
      expect(files).toEqual({ 'Projects/Final.md': 'para 1\npara 2\nadded on phone\n' });
    }
  });

  it('keeps both copies of a binary file changed on both devices', async () => {
    const { mac, phone } = await pair({ 'n.md': 'n\n' });
    await mac.fs.writeBinary('img.png', new Uint8Array([0x89, 0x50, 0, 1, 2]));
    await mac.engine.sync();
    await phone.engine.sync();
    await mac.fs.writeBinary('img.png', new Uint8Array([0x89, 0x50, 0, 9, 9, 9]));
    await phone.fs.writeBinary('img.png', new Uint8Array([0x89, 0x50, 0, 7]));
    await mac.engine.sync();
    const res = await phone.engine.sync();
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].copy).toMatch(/^img \(conflict from Mac .*\)\.png$/);
    expect([...(await phone.fs.readBinary('img.png'))]).toEqual([0x89, 0x50, 0, 7]);
    expect([...(await phone.fs.readBinary(res.conflicts[0].copy))]).toEqual([0x89, 0x50, 0, 9, 9, 9]);
  });

  it('connects an existing vault to an existing remote without deleting local-only files', async () => {
    const r = remote();
    const mac = await makeDevice('Mac', r, { 'shared.md': 'mac version\n', 'mac-only.md': 'm\n' });
    await mac.engine.sync();
    const phone = await makeDevice('Phone', r, { 'shared.md': 'phone version\n', 'phone-only.md': 'p\n' });
    const res = await phone.engine.sync();
    expect(res.merged).toBe(true);
    const files = await phone.files();
    expect(files['phone-only.md']).toBe('p\n');
    expect(files['mac-only.md']).toBe('m\n');
    expect(files['shared.md']).toBe('phone version\n');
    expect(conflictFiles(files).map((p) => files[p])).toEqual(['mac version\n']);
    await mac.engine.sync();
    expect(Object.keys(await mac.files()).sort()).toEqual(Object.keys(files).sort());
  });

  it('retries the push when another device pushed in between', async () => {
    const { r, mac, phone } = await pair({ 'a.md': 'a\n', 'b.md': 'b\n' });
    await mac.write('a.md', 'a2\n');
    await phone.write('b.md', 'b2\n');
    // Phone fetches first, then Mac pushes before Phone does: Phone's first push is rejected.
    let pushedByMac = false;
    const original = phone.engine['o'].http;
    phone.engine['o'].http = {
      async request(req) {
        if (!pushedByMac && req.url.endsWith('/git-receive-pack')) {
          pushedByMac = true;
          await mac.engine.sync();
        }
        return original.request(req);
      },
    };
    const res = await phone.engine.sync();
    expect(pushedByMac).toBe(true);
    expect(res.pushed).toBe(true);
    expect(await phone.files()).toEqual({ 'a.md': 'a2\n', 'b.md': 'b2\n' });
    expect(r.git('show', 'main:a.md')).toBe('a2\n');
    expect(r.git('show', 'main:b.md')).toBe('b2\n');
  });

  it('protects an edit saved while the sync was writing the working tree', async () => {
    const { mac, phone } = await pair({ 'Note.md': 'top\nmiddle\nbottom\n' });
    await mac.write('Note.md', 'top (mac)\nmiddle\nbottom\n');
    await mac.engine.sync();
    phone.engine['o'].beforeApply = async () => {
      await phone.write('Note.md', 'top\nmiddle\nbottom (typed during sync)\n');
    };
    const res = await phone.engine.sync();
    expect(res.conflicts).toEqual([]);
    expect(await phone.read('Note.md')).toBe('top (mac)\nmiddle\nbottom (typed during sync)\n');
    phone.engine['o'].beforeApply = undefined;
    await mac.engine.sync();
    expect(await mac.read('Note.md')).toBe('top (mac)\nmiddle\nbottom (typed during sync)\n');
  });

  it('sees a same-size edit made in the same millisecond as the index write', async () => {
    const r = remote();
    const mac = await makeDevice('Mac', r, { 'a.md': 'aaaa\n' });
    const realNow = Date.now;
    const frozen = realNow();
    Date.now = () => frozen;
    try {
      await mac.engine.sync();
      await mac.write('a.md', 'bbbb\n');
      await mac.engine.sync();
    } finally {
      Date.now = realNow;
    }
    expect(r.git('show', 'main:a.md')).toBe('bbbb\n');
  });

  it('syncs root dot folders, honors .gitignore and the built-in ignores', async () => {
    const { r, mac } = await pair({ 'n.md': 'n\n' });
    await mac.write('.gitignore', 'private/\n');
    await mac.write('private/secret.md', 's\n');
    await mac.write('.tessera/settings.json', '{}\n');
    await mac.write('.tessera/workspace.json', '{"layout":1}\n');
    await mac.write('.trash/old.md', 'old\n');
    await mac.write('.DS_Store', 'junk');
    await mac.engine.sync();
    const tracked = r.git('ls-tree', '-r', '--name-only', 'main').trim().split('\n').sort();
    expect(tracked).toEqual(['.gitignore', '.tessera/settings.json', 'n.md']);
  });

  it('never writes the token into the vault, git config or error messages', async () => {
    const { mac, phone } = await pair({ 'n.md': 'n\n' });
    await mac.write('n.md', 'n2\n');
    await mac.engine.sync();
    await phone.engine.sync();
    for (const d of [mac, phone]) {
      const stack = [''];
      while (stack.length) {
        for (const e of await d.fs.list(stack.pop()!)) {
          if (e.stat.type === 'folder') stack.push(e.path);
          else expect(new TextDecoder().decode(await d.fs.readBinary(e.path)).includes(TOKEN)).toBe(false);
        }
      }
    }
    const badRemote = makeBareRemote({ token: 'other-token' });
    remotes.push(badRemote);
    const bad = await makeDevice('Bad', badRemote);
    const err = await bad.engine.sync().catch((e) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).kind).toBe('auth');
    expect(String(err.message)).not.toContain(TOKEN);
  });

  it.each(['.GIT', '.g\u200cit', '.git\u200d', 'git~1', '\uff0egit', '.git.'])('refuses a remote tree with a %j folder', async (name) => {
    const r = remote();
    const work = path.join(r.root, 'evil');
    nodeFs.mkdirSync(work);
    const g = (...a: string[]) => execFileSync('git', ['-C', work, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } });
    g('init', '-q', '-b', 'main');
    const blob = execFileSync('git', ['-C', work, 'hash-object', '-w', '--stdin'], { input: 'pwned' }).toString().trim();
    const inner = execFileSync('git', ['-C', work, 'mktree'], { input: `100644 blob ${blob}\tconfig\n` }).toString().trim();
    const root = execFileSync('git', ['-C', work, 'mktree'], { input: `040000 tree ${inner}\t${name}\n100644 blob ${blob}\tok.md\n` }).toString().trim();
    const commit = g('commit-tree', root, '-m', 'evil').trim();
    g('update-ref', 'refs/heads/main', commit);
    g('push', '-q', r.repo, 'main');
    const victim = await makeDevice('Victim', r, { 'mine.md': 'mine\n' });
    const err = await victim.engine.sync().catch((e) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).kind).toBe('unsafe');
    expect(await victim.fs.stat('ok.md')).toBeNull();
    expect(await victim.read('mine.md')).toBe('mine\n');
  });

  it('finishes a working-tree update after the app was killed halfway', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i++) files[`n${i}.md`] = `note ${i}\n`;
    const { r, mac } = await pair(files);
    for (let i = 0; i < 20; i++) await mac.write(`n${i}.md`, `note ${i} edited\n`);
    await mac.engine.sync();

    // A fresh phone whose storage starts failing after a few note writes, like a killed process.
    class CrashingFS extends MemoryFS {
      budget = Infinity;
      override async writeBinary(p: string, d: Uint8Array) {
        if (!p.startsWith('.git') && this.budget-- <= 0) throw new Error('simulated crash');
        return super.writeBinary(p, d);
      }
    }
    const crashing = new CrashingFS('Phone');
    const git = await loadGit();
    const cfg = config('Phone');
    await writeSyncConfig(crashing, cfg);
    const first = new SyncEngine({ git, fs: crashing, config: cfg, http: r.http });
    crashing.budget = 5;
    await expect(first.sync()).rejects.toThrow(/simulated crash/);
    expect(await crashing.stat('.git/tessera-sync/journal.json')).not.toBeNull();
    // Meanwhile the user edits one of the files that was already written.
    await crashing.writeText('n0.md', 'note 0 edited\nand more on phone\n');

    crashing.budget = Infinity;
    const second = new SyncEngine({ git, fs: crashing, config: cfg, http: r.http });
    await second.sync();
    expect(await crashing.stat('.git/tessera-sync/journal.json')).toBeNull();
    for (let i = 1; i < 20; i++) expect(await crashing.readText(`n${i}.md`)).toBe(`note ${i} edited\n`);
    expect(await crashing.readText('n0.md')).toBe('note 0 edited\nand more on phone\n');
    expect(r.git('show', 'main:n0.md')).toBe('note 0 edited\nand more on phone\n');
    execFileSync('git', ['-C', r.repo, 'fsck', '--strict', '--no-dangling']);
  });

  it('runs one sync at a time and queues one follow-up', async () => {
    const { mac } = await pair({ 'a.md': 'a\n' });
    await mac.write('a.md', 'a2\n');
    const p1 = mac.engine.sync();
    expect(mac.engine.busy).toBe(true);
    const p2 = mac.engine.sync();
    const p3 = mac.engine.sync();
    expect(p3).toBe(p2);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.committed).toBe(1);
    expect(r2.committed).toBe(0);
    expect(mac.engine.busy).toBe(false);
  });

  it('lists per-file history with devices and restores an old version', async () => {
    const { mac, phone } = await pair({ 'Note.md': 'v1\n' });
    await phone.write('Note.md', 'v2\n');
    await phone.engine.sync();
    await mac.engine.sync();
    await mac.write('Note.md', 'v3\n');
    await mac.engine.sync();
    const history = await mac.engine.fileHistory('Note.md');
    expect(history.map((h) => h.device)).toEqual(['Mac', 'Phone', 'Mac']);
    expect(await mac.engine.readTextAt(history[1].oid, 'Note.md')).toBe('v2\n');
    expect(await mac.engine.readTextAt(history[2].oid, 'Note.md')).toBe('v1\n');
    const activity = await mac.engine.activity();
    expect(activity.length).toBeGreaterThanOrEqual(3);
    expect(activity[0].ok).toBe(true);
    expect((await mac.engine.recentCommits(5))[0].device).toBe('Mac');
  });

  it('fetches a shallow history when a depth is set and still merges', async () => {
    const r = remote();
    const mac = await makeDevice('Mac', r, { 'a.md': '0\n', 'b.md': 'b\n' });
    await mac.engine.sync();
    for (let i = 1; i <= 5; i++) {
      await mac.write('a.md', `${i}\n`);
      await mac.engine.sync();
    }
    const phone = await makeDevice('Phone', r, {}, { depth: 2 });
    await phone.engine.sync();
    expect(await phone.fs.stat('.git/shallow')).not.toBeNull();
    await mac.write('a.md', 'mac\n');
    await mac.engine.sync();
    await phone.write('b.md', 'phone\n');
    const res = await phone.engine.sync();
    expect(res.conflicts).toEqual([]);
    expect(await phone.files()).toEqual({ 'a.md': 'mac\n', 'b.md': 'phone\n' });
  });

  it('reports ahead and behind counts', async () => {
    const { mac, phone } = await pair({ 'a.md': 'a\n' });
    await mac.write('a.md', 'a2\n');
    await mac.engine.sync();
    await phone.write('b.md', 'b\n');
    await phone.engine.sync({ localOnly: true });
    expect(await phone.engine.aheadBehind()).toEqual({ ahead: 1, behind: 0 });
    await phone.engine.sync();
    expect(await phone.engine.aheadBehind()).toEqual({ ahead: 0, behind: 0 });
  });
});
