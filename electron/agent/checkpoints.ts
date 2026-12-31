import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentCheckpointFile, AgentFileChange } from '../../src/platform/agentNative';
import { resolveReal, writeChecked } from '../fsOps';
import { validateExclude, validateRelPath } from './options';

const REF = 'refs/heads/checkpoints';
/** One ref per checkpoint, with no parent commits, so that an old one can be dropped on its own. */
const KEEP = 'refs/keep';
const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** An unchanged state keeps its id only this long, so that an id in use is never near its expiry. */
const REUSE_MS = 24 * 60 * 60_000;
const EXCLUDE_STATE = 'tessera-exclude.json';
const UNAVAILABLE = 'This checkpoint is no longer available.';
const MAX_TRACKED_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_RESTORE = 5000;
const GIT_TIMEOUT_MS = 5 * 60_000;

interface Entry {
  mode: string;
  hash: string;
  size: number;
  path: string;
}

/** One line of a gitignore file that matches exactly this vault-relative path. */
export function excludeLine(rel: string): string {
  const escaped = rel.replace(/[\\*?[\]]/g, '\\$&').replace(/[\r\n]/g, '?').replace(/ +$/, (s) => '\\ '.repeat(s.length));
  return `/${escaped}`;
}

/**
 * Whether a path is in the vault's trash or an excluded file or folder. Checked here because a
 * negated pattern in the vault's `.gitignore` overrides the repository's own exclude file.
 */
function excluder(exclude: string[]): (rel: string) => boolean {
  const key = (s: string) => (process.platform === 'darwin' ? s.normalize('NFC').toLowerCase() : s.normalize('NFC'));
  const set = new Set(['.trash', ...exclude].map(key));
  return (rel) => {
    const parts = key(rel).split('/');
    return parts.includes('.trash') || parts.some((_, i) => set.has(parts.slice(0, i + 1).join('/')));
  };
}

/** Files too large to keep and nested repositories, whose contents git cannot add from outside. */
async function unkeepable(root: string, excluded: (rel: string) => boolean): Promise<string[]> {
  const lines: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && entries.some((e) => e.name === '.git')) {
      lines.push(`${excludeLine(rel)}/`);
      return;
    }
    const files: string[] = [];
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === '.git' || excluded(child)) continue;
      if (e.isDirectory()) await walk(path.join(dir, e.name), child);
      else if (e.isFile()) files.push(e.name);
    }
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(files.slice(i, i + 64).map(async (name) => {
        const st = await fs.promises.lstat(path.join(dir, name)).catch(() => null);
        if (st && st.size > MAX_TRACKED_BYTES) lines.push(excludeLine(rel ? `${rel}/${name}` : name));
      }));
    }
  };
  await walk(root, '');
  return lines.sort();
}

const nfc = (s: string) => s.normalize('NFC');

/** Null when nothing is there, or a folder on the way has become a link and so no longer holds the file. */
async function lstatNoLinkedParent(root: string, rel: string): Promise<fs.Stats | null> {
  let cur = root;
  let st: fs.Stats | null = null;
  for (const part of rel.split('/')) {
    if (st && !st.isDirectory()) return null;
    cur = path.join(cur, part);
    st = await fs.promises.lstat(cur).catch(() => null);
    if (!st) return null;
  }
  return st;
}

/**
 * Restoring through a linked folder would overwrite or trash the unrelated file the link leads to,
 * even one inside the vault.
 */
async function refuseLinkedParent(root: string, rel: string): Promise<void> {
  let cur = root;
  for (const part of rel.split('/').slice(0, -1)) {
    let next = path.join(cur, part);
    let st = await fs.promises.lstat(next).catch(() => null);
    if (!st) {
      // Linux keeps spellings apart, while a restore writes into the folder under either one.
      const other = (await fs.promises.readdir(cur).catch(() => [])).find((n) => nfc(n) === nfc(part));
      if (other === undefined) return;
      next = path.join(cur, other);
      st = await fs.promises.lstat(next);
    }
    if (st.isSymbolicLink()) throw new Error('a folder on the way is a link, so nothing was changed');
    cur = next;
  }
}

/** Whether a checkpoint left this path out, so its absence there says nothing about the file. */
function leftOut(skipped: Set<string>, rel: string): boolean {
  if (skipped.has(rel)) return true;
  for (let i = rel.indexOf('/'); i >= 0; i = rel.indexOf('/', i + 1)) if (skipped.has(rel.slice(0, i + 1))) return true;
  return false;
}

const nulList = (out: Buffer) => out.toString('utf8').split('\0').filter(Boolean);

/**
 * A Git repository per vault, outside the vault, that records its files between agent turns.
 * It never reads or writes the vault's own `.git`, though the vault's `.gitignore` applies.
 */
export class Checkpoints {
  private queues = new Map<string, Promise<unknown>>();
  private expired = new Set<string>();

  constructor(private base: string, private git: () => Promise<string | null>, private now: () => number = Date.now) {}

  private dir(root: string): string {
    return path.join(this.base, crypto.createHash('sha256').update(root).digest('hex').slice(0, 32));
  }

  private queue<T>(root: string, task: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(root) ?? Promise.resolve()).then(task, task);
    this.queues.set(root, next.catch(() => {}));
    return next;
  }

  private async run(bin: string, root: string, args: string[], stdin?: string, okCodes: number[] = [0], extraEnv: NodeJS.ProcessEnv = {}): Promise<Buffer> {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
    Object.assign(env, {
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_LITERAL_PATHSPECS: '1',
    });
    // `init --bare` refuses a work tree.
    if (args[0] !== 'init') Object.assign(env, { GIT_DIR: this.dir(root), GIT_WORK_TREE: root });
    Object.assign(env, extraEnv);
    const config = [
      // A reflog would keep dropped checkpoints reachable; git writes one here because a work tree is set.
      'core.logAllRefUpdates=false',
      `core.hooksPath=${os.devNull}`, 'core.fsmonitor=false', 'core.autocrlf=false', 'core.quotepath=false', 'core.symlinks=true',
      // The user's own excludes file is found without any config, so it is named away here.
      `core.excludesFile=${os.devNull}`, `core.attributesFile=${os.devNull}`,
      'user.name=Tessera', 'user.email=tessera@localhost', 'commit.gpgsign=false',
    ];
    return new Promise((resolve, reject) => {
      const child = execFile(
        bin,
        [...config.flatMap((c) => ['-c', c]), ...args],
        { cwd: root, env, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS },
        (err, stdout, stderr) => {
          const code = err ? (err as { code?: unknown }).code : 0;
          if (typeof code === 'number' && okCodes.includes(code)) resolve(stdout);
          else reject(new Error(`Checkpoint git ${args[0]} failed: ${String(stderr).trim() || err?.message}`));
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(stdin);
    });
  }

  private async open(): Promise<string> {
    const bin = await this.git();
    if (!bin) throw new Error('Checkpoints need Git, which was not found on this computer.');
    return bin;
  }

  private async init(bin: string, root: string): Promise<string> {
    const dir = this.dir(root);
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      // An empty template keeps sample hooks and the default exclude file out.
      await this.run(bin, root, ['init', '--bare', '--quiet', '--template=', dir]);
    }
    await fs.promises.mkdir(path.join(dir, 'info'), { recursive: true });
    // Stored bytes must equal the file's, whatever line ending rules the vault's .gitattributes sets.
    await fs.promises.writeFile(path.join(dir, 'info/attributes'), '* -text -eol -filter -ident -working-tree-encoding\n');
    return dir;
  }

  /** Drops checkpoints past their age, along with the objects only they held. */
  private async expire(bin: string, root: string): Promise<void> {
    const refs = (await this.run(bin, root, ['for-each-ref', '--format=%(committerdate:unix) %(refname)', KEEP, REF])).toString().split('\n').filter(Boolean);
    const cutoff = (this.now() - MAX_AGE_MS) / 1000;
    const old = refs.map((line) => line.split(' ')).filter(([date]) => Number(date) < cutoff);
    if (!old.length) return;
    await this.run(bin, root, ['update-ref', '--stdin'], old.map(([, ref]) => `delete ${ref}\n`).join(''));
    await this.run(bin, root, ['gc', '--quiet', '--prune=now']);
  }

  snapshot(root: string, exclude: string[] = [], policy?: string[]): Promise<string | null> {
    return this.queue(root, async () => {
      const bin = await this.git();
      if (!bin) return null;
      const paths = [...new Set(validateExclude(exclude).map(nfc))].sort();
      const unsafe = paths.find((p) => /[\r\n]/.test(p));
      if (unsafe !== undefined) throw new Error(`Checkpoints cannot leave out ${JSON.stringify(unsafe)} because its name holds a line break. Rename it or remove the exclusion.`);
      // A new link alias of an excluded folder changes `exclude` only. Git stores links as links, so no
      // earlier checkpoint holds files under the alias and none has to be discarded.
      const state = JSON.stringify(policy === undefined ? paths : [...new Set(validateExclude(policy).map(nfc))].sort());
      const stateFile = path.join(this.dir(root), EXCLUDE_STATE);
      // Older checkpoints may hold what is excluded now, so none of them survive a change of the policy.
      if ((await fs.promises.readFile(stateFile, 'utf8').catch(() => null)) !== state) {
        await fs.promises.rm(this.dir(root), { recursive: true, force: true });
      }
      const dir = await this.init(bin, root);
      await fs.promises.writeFile(stateFile, state);
      // Only this queue writes here, so a lock is what a killed run left behind.
      const kept = await fs.promises.readdir(path.join(dir, KEEP)).catch(() => []);
      const locks = ['index.lock', 'packed-refs.lock', `${REF}.lock`, ...kept.filter((n) => n.endsWith('.lock')).map((n) => `${KEEP}/${n}`)];
      for (const lock of locks) await fs.promises.rm(path.join(dir, lock), { force: true });
      if (!this.expired.has(root)) {
        this.expired.add(root);
        await this.expire(bin, root);
      }
      const excluded = excluder(paths);
      const patterns = paths.flatMap((p) => [...new Set([p, p.normalize('NFD')])].map(excludeLine));
      await fs.promises.writeFile(path.join(dir, 'info/exclude'), ['.trash/', ...patterns, ...(await unkeepable(root, excluded)), ''].join('\n'));
      // Excludes do not apply to what the index already holds, such as a file that has grown too large.
      const stale = await this.run(bin, root, ['ls-files', '-z', '-c', '-i', '--exclude-standard']);
      if (stale.length) await this.run(bin, root, ['update-index', '--force-remove', '-z', '--stdin'], stale.toString('utf8'));
      // Not `add -A`, which would store a copy of an excluded file that `.gitignore` re-includes.
      // Changed and removed files go first, since a file that became a folder blocks what is now inside it.
      for (const [which, mode] of [['-m', ['--remove']], ['-o', ['--add', '--replace']]] as const) {
        const found = nulList(await this.run(bin, root, ['ls-files', '-z', which, '--exclude-standard'])).filter((p) => !excluded(p));
        if (found.length) await this.run(bin, root, ['update-index', ...mode, '-z', '--stdin'], `${found.join('\0')}\0`);
      }
      const tree = (await this.run(bin, root, ['write-tree'])).toString().trim();
      const ignored = nulList(await this.run(bin, root, ['ls-files', '-z', '-o', '-i', '--exclude-standard'])).filter((p) => !excluded(p));
      // Excluded paths are listed as given, file or folder, so a restore never takes one for a new file.
      const skipped = [...ignored, ...['.trash', ...paths].flatMap((p) => [p, `${p}/`])];
      const message = `snapshot\n\n${JSON.stringify(skipped)}\n`;
      const now = this.now();
      const previous = (await this.run(bin, root, ['rev-parse', '-q', '--verify', REF], undefined, [0, 1])).toString().trim();
      if (previous) {
        const commit = (await this.run(bin, root, ['cat-file', 'commit', previous])).toString('utf8');
        const at = Number(/^committer .* (\d+) [+-]\d{4}$/m.exec(commit)?.[1]) * 1000;
        if (now - at < REUSE_MS && commit.startsWith(`tree ${tree}\n`) && commit.slice(commit.indexOf('\n\n') + 2) === message) return previous;
      }
      const date = `@${Math.floor(now / 1000)} +0000`;
      const id = (await this.run(bin, root, ['commit-tree', tree, '-F', '-'], message, [0], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })).toString().trim();
      await this.run(bin, root, ['update-ref', `${KEEP}/${id}`, id]);
      await this.run(bin, root, ['update-ref', REF, id]);
      return id;
    });
  }

  private async known(bin: string, root: string, id: string): Promise<void> {
    if (!fs.existsSync(path.join(this.dir(root), 'HEAD'))) throw new Error(UNAVAILABLE);
    const found = await this.run(bin, root, ['cat-file', '--batch-check'], `${id}\n`);
    if (!found.toString().startsWith(`${id} commit `)) throw new Error(UNAVAILABLE);
  }

  private async skipped(bin: string, root: string, id: string): Promise<Set<string>> {
    const commit = (await this.run(bin, root, ['cat-file', 'commit', id])).toString('utf8');
    const body = commit.slice(commit.indexOf('\n\n') + 2);
    return new Set((JSON.parse(body.slice(body.indexOf('\n\n') + 2)) as string[]).map(nfc));
  }

  /**
   * `to` with the files it leaves out (ignored or too large) added as they are on disk now, so that
   * neither an ignore rule nor growth can hide an edit to a file `from` holds.
   */
  private async withLeftOut(bin: string, root: string, from: Entry[], to: string, skippedTo: Set<string>) {
    const inTo = new Set((await this.tree(bin, root, to)).map((e) => e.path));
    const gone = new Set<string>();
    const large = new Set<string>();
    const present: string[] = [];
    for (const { path: name } of from) {
      if (inTo.has(name) || !leftOut(skippedTo, nfc(name))) continue;
      const st = await lstatNoLinkedParent(root, name);
      if (!st || st.isDirectory()) gone.add(nfc(name));
      // Over the tracking limit it cannot equal what was stored, so it is not copied into the repository.
      else if (st.size > MAX_TRACKED_BYTES) large.add(nfc(name));
      else present.push(name);
    }
    if (!present.length) return { tree: to, gone, large };
    const env = { GIT_INDEX_FILE: path.join(this.dir(root), 'index.changes') };
    try {
      await this.run(bin, root, ['read-tree', to], undefined, [0], env);
      await this.run(bin, root, ['update-index', '--add', '-z', '--stdin'], `${present.join('\0')}\0`, [0], env);
      const tree = (await this.run(bin, root, ['write-tree'], undefined, [0], env)).toString().trim();
      return { tree, gone, large };
    } finally {
      await fs.promises.rm(env.GIT_INDEX_FILE, { force: true });
    }
  }

  changes(root: string, from: string, to: string): Promise<AgentFileChange[]> {
    return this.queue(root, async () => {
      const bin = await this.open();
      await this.known(bin, root, from);
      await this.known(bin, root, to);
      const skippedFrom = await this.skipped(bin, root, from);
      const skippedTo = await this.skipped(bin, root, to);
      const fromTree = await this.tree(bin, root, from);
      const { tree, gone, large } = await this.withLeftOut(bin, root, fromTree, to, skippedTo);
      const hidden = new Map(fromTree.filter((e) => leftOut(skippedTo, nfc(e.path))).map((e) => [nfc(e.path), e]));
      const diff = (format: string) => this.run(bin, root, ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', format, '-z', from, tree, '--']);
      const counts = new Map<string, { binary: boolean; added: number; removed: number }>();
      for (const record of nulList(await diff('--numstat'))) {
        const [added, removed, ...name] = record.split('\t');
        counts.set(name.join('\t'), { binary: added === '-', added: Number(added) || 0, removed: Number(removed) || 0 });
      }
      const status = nulList(await diff('--name-status'));
      const out: AgentFileChange[] = [];
      for (let i = 0; i + 1 < status.length; i += 2) {
        const [code, name] = [status[i], status[i + 1]];
        const rel = nfc(name);
        // A file `from` left out was not necessarily added.
        if (code === 'A' && leftOut(skippedFrom, rel)) continue;
        const row: AgentFileChange = { path: rel, status: code === 'A' ? 'added' : code === 'D' && !large.has(rel) ? 'deleted' : 'modified', ...counts.get(name)! };
        const stored = hidden.get(rel);
        if (stored && !row.binary) {
          const onDisk = gone.has(rel) ? 0 : (await lstatNoLinkedParent(root, name))?.size ?? 0;
          row.binary = large.has(rel) || Math.max(stored.size, onDisk) > MAX_TEXT_BYTES;
        }
        if (stored && row.binary) row.added = row.removed = 0;
        out.push(row);
      }
      return out;
    });
  }

  private async tree(bin: string, root: string, id: string, only?: string): Promise<Entry[]> {
    const out = await this.run(bin, root, ['ls-tree', '-r', '-z', '-l', '--full-tree', id, ...(only === undefined ? [] : ['--', only])]);
    return nulList(out).map((record) => {
      const tab = record.indexOf('\t');
      const [mode, , hash, size] = record.slice(0, tab).split(/ +/);
      return { mode, hash, size: Number(size) || 0, path: record.slice(tab + 1) };
    });
  }

  read(root: string, id: string, rel: string): Promise<AgentCheckpointFile> {
    return this.queue(root, async () => {
      const bin = await this.open();
      await this.known(bin, root, id);
      let entry = (await this.tree(bin, root, id, rel)).find((e) => e.path === rel);
      // Git keeps the spelling found on disk, while the app names files in NFC.
      entry ??= (await this.tree(bin, root, id)).find((e) => nfc(e.path) === nfc(rel));
      if (!entry) return null;
      if (entry.size > MAX_TEXT_BYTES) return { binary: true };
      const bytes = await this.run(bin, root, ['cat-file', 'blob', entry.hash]);
      return bytes.subarray(0, 8000).includes(0) ? { binary: true } : { text: bytes.toString('utf8') };
    });
  }

  /** The vault's trash folder, refused when a link would send trashed files somewhere else. */
  private async trashFolder(root: string): Promise<string> {
    const realRoot = await fs.promises.realpath(root);
    const dir = path.join(realRoot, '.trash');
    await fs.promises.mkdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    if (!(await fs.promises.lstat(dir)).isDirectory()) throw new Error('.trash is not a real folder, so the file was left in place');
    const inside = path.relative(realRoot, await fs.promises.realpath(dir));
    if (inside.startsWith('..') || path.isAbsolute(inside) || inside.split(path.sep).some((s) => s.toLowerCase() === '.git')) {
      throw new Error('.trash leads out of the vault, so the file was left in place');
    }
    return dir;
  }

  /** Moves a file into the vault's trash under a free name, so a restore never destroys data. */
  private async trash(root: string, abs: string): Promise<void> {
    const dir = await this.trashFolder(root);
    const { name, ext } = path.parse(abs);
    for (let i = 1; ; i++) {
      const dest = path.join(dir, `${name}${i > 1 ? ` ${i}` : ''}${ext}`);
      if (await fs.promises.lstat(dest).then(() => true, () => false)) continue;
      return fs.promises.rename(abs, dest);
    }
  }

  restore(root: string, id: string, paths: string[]): Promise<string[]> {
    return this.queue(root, async () => {
      if (!Array.isArray(paths) || paths.length > MAX_RESTORE) throw new TypeError(`paths must be an array of at most ${MAX_RESTORE} paths`);
      const inGit = (p: string) => p.split(/[\\/]/).some((s) => s.toLowerCase() === '.git');
      // Every path is checked before the first one changes.
      for (const p of paths) {
        validateRelPath(p);
        if (p.includes('\\') || inGit(p)) throw new Error(`EACCES: cannot restore ${p}`);
        const real = await resolveReal(root, p, 'entry');
        if (inGit(path.relative(await fs.promises.realpath(root), real))) throw new Error(`EACCES: cannot restore ${p}`);
      }
      const bin = await this.open();
      await this.known(bin, root, id);
      const entries = new Map((await this.tree(bin, root, id)).map((e) => [nfc(e.path), e]));
      const skipped = await this.skipped(bin, root, id);
      const changed: string[] = [];
      const failures: string[] = [];
      const each = async (list: string[], fn: (p: string) => Promise<boolean>) => {
        for (const p of list) {
          try {
            if (await fn(p)) changed.push(p);
          } catch (err) {
            failures.push(`${p} (${err instanceof Error ? err.message : String(err)})`);
          }
        }
      };
      const unique = [...new Set(paths)];
      // Deletions go first: a case-only rename must not remove the file that was just written back.
      await each(unique.filter((p) => !entries.has(nfc(p)) && !leftOut(skipped, nfc(p))), async (p) => {
        await refuseLinkedParent(root, p);
        const abs = await resolveReal(root, p, 'entry');
        const st = await fs.promises.lstat(abs).catch(() => null);
        if (!st || st.isDirectory()) return false;
        await this.trash(root, abs);
        return true;
      });
      await each(unique.filter((p) => entries.has(nfc(p))), async (p) => {
        await refuseLinkedParent(root, p);
        const entry = entries.get(nfc(p))!;
        // Recreating a link could point outside the vault, so links are left as they are.
        if (entry.mode !== '100644' && entry.mode !== '100755') return false;
        const bytes = await this.run(bin, root, ['cat-file', 'blob', entry.hash]);
        const abs = await resolveReal(root, p, 'entry');
        const st = await fs.promises.lstat(abs).catch(() => null);
        if (st?.isSymbolicLink()) await fs.promises.unlink(abs);
        else if (st?.isDirectory()) await fs.promises.rmdir(abs);
        let { written } = await writeChecked(root, p, bytes, { skipIfSame: true });
        const real = await resolveReal(root, p);
        const after = await fs.promises.stat(real);
        const mode = after.mode & 0o777;
        const executable = entry.mode === '100755';
        if (executable !== !!(mode & 0o100)) {
          // A mode belongs to the inode, which a name outside the vault may share: write a new file first.
          if (after.nlink > 1) await writeChecked(root, p, bytes);
          await fs.promises.chmod(real, executable ? mode | 0o111 : mode & ~0o111);
          written = true;
        }
        return written;
      });
      if (failures.length) throw new Error(`Restored ${changed.length} files. ${failures.length} could not be restored: ${failures.slice(0, 5).join('; ')}`);
      return changed;
    });
  }
}
