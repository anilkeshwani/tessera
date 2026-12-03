import { describe, expect, it } from 'vitest';
import { MemoryFS } from '../../src/core/fs/memory';
import { GIT_DIR_ROOT, VaultGitFs } from '../../src/core/sync/fsShim';
import { checkRemoteUrl, isGitRequestFor } from '../../src/core/sync/remoteUrl';
import { BUILTIN_IGNORES, unsafeRemotePath } from '../../src/core/sync/paths';
import { loadGit } from '../../src/core/sync/gitApi';
import { filterRequestHeaders, restrictToRemote } from '../../src/core/sync/http';

const P = (rel: string) => `${GIT_DIR_ROOT}/${rel}`;

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe('VaultGitFs', () => {
  it('reads and writes text and bytes, creating parents', async () => {
    const vfs = new MemoryFS('v');
    const fs = new VaultGitFs(vfs).promises;
    await fs.writeFile(P('a/b/c.txt'), 'hello');
    expect(await fs.readFile(P('a/b/c.txt'), 'utf8')).toBe('hello');
    expect(await fs.readFile(P('a/b/c.txt'), { encoding: 'utf8' })).toBe('hello');
    expect([...(await fs.readFile(P('a/b/c.txt')) as Uint8Array)]).toEqual([104, 101, 108, 108, 111]);
    await fs.writeFile(P('bin'), new Uint8Array([0, 255]));
    expect([...(await fs.readFile(P('bin')) as Uint8Array)]).toEqual([0, 255]);
  });

  it('reports Node error codes', async () => {
    const vfs = new MemoryFS('v', { 'f.md': 'x', 'd/e.md': 'y' });
    const fs = new VaultGitFs(vfs).promises;
    expect(await codeOf(fs.readFile(P('missing')))).toBe('ENOENT');
    expect(await codeOf(fs.stat(P('missing')))).toBe('ENOENT');
    expect(await codeOf(fs.lstat(P('missing/deeper')))).toBe('ENOENT');
    expect(await codeOf(fs.readFile(P('d')))).toBe('EISDIR');
    expect(await codeOf(fs.readdir(P('f.md')))).toBe('ENOTDIR');
    expect(await codeOf(fs.readdir(P('nope')))).toBe('ENOENT');
    expect(await codeOf(fs.unlink(P('d')))).toBe('EISDIR');
    expect(await codeOf(fs.unlink(P('nope')))).toBe('ENOENT');
    expect(await codeOf(fs.mkdir(P('d')))).toBe('EEXIST');
    expect(await codeOf(fs.readlink(P('f.md')))).toBe('ENOTSUP');
  });

  it('refuses to remove a non-empty folder with rmdir and declares one parameter', async () => {
    const vfs = new MemoryFS('v', { 'd/e.md': 'y' });
    const shim = new VaultGitFs(vfs);
    expect(shim.promises.rmdir.length).toBe(1);
    expect(await codeOf(shim.promises.rmdir(P('d')))).toBe('ENOTEMPTY');
    expect(await vfs.stat('d/e.md')).not.toBeNull();
    await shim.promises.unlink(P('d/e.md'));
    await shim.promises.rmdir(P('d'));
    expect(await vfs.stat('d')).toBeNull();
    expect(await codeOf(shim.promises.rmdir(P('')))).toBe('EBUSY');
  });

  it('confines every path to the vault', async () => {
    const shim = new VaultGitFs(new MemoryFS('v'));
    expect(await codeOf(shim.promises.readFile('/etc/passwd'))).toBe('EACCES');
    expect(await codeOf(shim.promises.readFile(P('../x')))).toBe('EACCES');
    expect(await codeOf(shim.promises.writeFile(P('a/../../x'), 'x'))).toBe('EACCES');
    expect(shim.rel(`${GIT_DIR_ROOT}/.`)).toBe('');
    expect(shim.rel(`${GIT_DIR_ROOT}/./a//b/`)).toBe('a/b');
  });

  it('returns numeric stat fields so index comparisons are stable', async () => {
    const vfs = new MemoryFS('v', { 'n.md': 'abc' });
    const st = await new VaultGitFs(vfs).promises.stat(P('n.md'));
    for (const k of ['ino', 'dev', 'uid', 'gid', 'mode', 'size', 'mtimeMs', 'ctimeMs'] as const) expect(Number.isFinite(st[k])).toBe(true);
    expect(st.isFile()).toBe(true);
    expect(st.isSymbolicLink()).toBe(false);
    expect(st.ctimeMs).toBe(st.mtimeMs);
  });

  it('serves stats from one listing per folder during a scan', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`d/n${i}.md`] = String(i);
    const shim = new VaultGitFs(new MemoryFS('v', files));
    shim.beginScan(Infinity);
    const names = await shim.promises.readdir(P('d'));
    const before = shim.counters.stat;
    for (const n of names) await shim.promises.lstat(P(`d/${n}`));
    expect(shim.counters.stat - before).toBe(0);
    expect(await codeOf(shim.promises.lstat(P('d/absent.md')))).toBe('ENOENT');
    shim.endScan();
  });

  it('caches .gitignore reads (including missing ones) during a scan only', async () => {
    const vfs = new MemoryFS('v', { '.gitignore': 'x\n' });
    const shim = new VaultGitFs(vfs);
    shim.beginScan(Infinity);
    await shim.promises.readFile(P('.gitignore'), 'utf8');
    await shim.promises.readFile(P('.gitignore'), 'utf8');
    await codeOf(shim.promises.readFile(P('sub/.gitignore'), 'utf8'));
    await codeOf(shim.promises.readFile(P('sub/.gitignore'), 'utf8'));
    expect(shim.counters.read).toBe(1);
    await shim.promises.writeFile(P('.gitignore'), 'y\n');
    expect(await shim.promises.readFile(P('.gitignore'), 'utf8')).toBe('y\n');
    shim.endScan();
  });

  it('marks files modified at or after the racy cutoff as stale', async () => {
    const vfs = new MemoryFS('v', { 'n.md': 'abc' });
    const shim = new VaultGitFs(vfs);
    const st = (await vfs.stat('n.md'))!;
    shim.beginScan(st.mtime);
    expect((await shim.promises.stat(P('n.md'))).ctimeMs).toBe(0);
    shim.endScan();
    shim.beginScan(st.mtime + 1);
    expect((await shim.promises.stat(P('n.md'))).ctimeMs).toBe(st.mtime);
    shim.endScan();
  });

  it('writes git objects through a temp file and rename', async () => {
    const vfs = new MemoryFS('v');
    const renames: string[] = [];
    const orig = vfs.rename.bind(vfs);
    vfs.rename = async (a, b) => {
      renames.push(`${a.replace(/\.sync-tmp-\w+$/, '.tmp')} -> ${b}`);
      return orig(a, b);
    };
    const fs = new VaultGitFs(vfs).promises;
    await fs.writeFile(P('.git/objects/ab/' + 'c'.repeat(38)), new Uint8Array([1]));
    expect(renames).toEqual([`.git/objects/ab/${'c'.repeat(38)}.tmp -> .git/objects/ab/${'c'.repeat(38)}`]);
    expect((await vfs.list('.git/objects/ab')).map((e) => e.path)).toEqual([`.git/objects/ab/${'c'.repeat(38)}`]);
  });

  it('works as the fs of isomorphic-git end to end', async () => {
    const git = await loadGit();
    const vfs = new MemoryFS('v', { 'a.md': 'A', 'sub/b.md': 'B', '.gitignore': 'ignored.md\n', 'ignored.md': 'I' });
    const fs = new VaultGitFs(vfs);
    await git.init({ fs, dir: GIT_DIR_ROOT, defaultBranch: 'main' });
    await vfs.writeText('.git/info/exclude', BUILTIN_IGNORES.join('\n'));
    await vfs.writeText('.trash/x.md', 'trash');
    const rows = await git.statusMatrix({ fs, dir: GIT_DIR_ROOT });
    expect(rows.map((r) => r[0]).sort()).toEqual(['.gitignore', 'a.md', 'sub/b.md']);
    await git.add({ fs, dir: GIT_DIR_ROOT, filepath: ['.gitignore', 'a.md', 'sub/b.md'] });
    const oid = await git.commit({ fs, dir: GIT_DIR_ROOT, message: 'm', author: { name: 'n', email: 'e@x' } });
    expect((await git.readBlob({ fs, dir: GIT_DIR_ROOT, oid, filepath: 'sub/b.md' })).blob).toEqual(new TextEncoder().encode('B'));
  });
});

describe('remote URL validation', () => {
  it('accepts https repository URLs and normalizes them', () => {
    expect(checkRemoteUrl(' https://github.com/me/notes.git/ ')).toEqual({ ok: true, url: 'https://github.com/me/notes.git', host: 'github.com' });
    expect(checkRemoteUrl('https://git.example.com:8443/team/notes').ok).toBe(true);
  });

  it('rejects other schemes, embedded credentials and odd paths', () => {
    for (const bad of [
      'http://github.com/me/notes.git',
      'git@github.com:me/notes.git',
      'ssh://git@github.com/me/notes.git',
      'file:///tmp/repo',
      'https://user:tok@github.com/me/notes.git',
      'https://tok@github.com/me/notes.git',
      'https://github.com',
      'https://github.com/me/notes.git?x=1',
      'https://github.com/me/../notes.git',
      'javascript:alert(1)',
      '',
    ]) {
      expect(checkRemoteUrl(bad).ok, bad).toBe(false);
    }
  });

  it('restricts requests to the configured repository endpoints', async () => {
    const remote = 'https://github.com/me/notes.git';
    expect(isGitRequestFor(remote, 'https://github.com/me/notes.git/info/refs?service=git-upload-pack')).toBe(true);
    expect(isGitRequestFor(remote, 'https://github.com/me/notes.git/git-receive-pack')).toBe(true);
    expect(isGitRequestFor(remote, 'https://evil.com/me/notes.git/git-upload-pack')).toBe(false);
    expect(isGitRequestFor(remote, 'http://github.com/me/notes.git/git-upload-pack')).toBe(false);
    expect(isGitRequestFor(remote, 'https://github.com/other/repo.git/git-upload-pack')).toBe(false);
    expect(isGitRequestFor(remote, 'https://github.com/me/notes.git/info/refs?service=other')).toBe(false);
    expect(isGitRequestFor(remote, 'https://github.com/me/notes.git/objects/info/packs')).toBe(false);
    expect(isGitRequestFor(remote, 'https://u:p@github.com/me/notes.git/git-upload-pack')).toBe(false);
    const http = restrictToRemote(remote, { request: async () => ({ url: '', statusCode: 200, statusMessage: 'OK' }) });
    await expect(http.request({ url: 'https://evil.com/x/git-upload-pack' })).rejects.toThrow(/configured repository/);
  });

  it('drops Authorization and unknown headers supplied by the caller', () => {
    expect(filterRequestHeaders({ Authorization: 'Basic x', 'Content-Type': 'a', Cookie: 'c', 'Git-Protocol': 'version=2' })).toEqual({ 'Content-Type': 'a', 'Git-Protocol': 'version=2' });
  });
});

describe('unsafe remote paths', () => {
  it('rejects escapes, git internals and control characters', () => {
    for (const p of ['../x.md', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', '.git/config', 'sub/.GIT/hooks/x', '.git /x', 'GIT~1/x', 'a//b', 'a/./b', 'bad\u0000name', 'tab\tname', '']) {
      expect(unsafeRemotePath(p), JSON.stringify(p)).not.toBeNull();
    }
  });

  it('rejects every spelling a file system may alias to .git or .gitmodules', () => {
    const bypasses = [
      '.g\u200cit', '.GIT', '.git.', '.git ', '.git. . ', 'git~1', 'GIT~2', '.git::$INDEX_ALLOCATION', '.git\u200d', '\ufeff.git',
      '\uff0egit', '.\uff47\uff49\uff54', '\uff0e\uff27\uff29\uff34', '.gi\u0074\u202e',
      '.gitmodules', '.GitModules', '.gitmodules.', '.git\u200cmodules', 'gitmod~1', 'GITMOD~4', '.\uff47itmodules',
      '.GITATTRIBUTES', 'gitatt~1', '.GITIGNORE ', 'gitign~2',
      'a:b', 'x\u0001', 'x\u007f',
    ];
    for (const seg of bypasses) {
      for (const p of [seg, `${seg}/config`, `sub/${seg}/hooks/x`]) expect(unsafeRemotePath(p), JSON.stringify(p)).not.toBeNull();
    }
  });

  it('accepts ordinary vault paths', () => {
    for (const p of ['Note.md', 'Folder/Sub/Note with spaces.md', '.tessera/settings.json', '.gitignore', '.gitattributes', 'sub/.gitignore', 'Ünïcödé/日本語.md', '.github/x.md', '.gitkeep', 'git~notes.md', '.obsidian/plugins/git/main.js', 'gitmodules.md']) {
      expect(unsafeRemotePath(p), p).toBeNull();
    }
  });
});
