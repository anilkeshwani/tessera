import type { GitBlameLine, GitBranch, GitCommit, GitCommitFile, GitCommitFiles, GitFileChange, GitStash, GitStatusCode, GitTag, GitWorktree } from '../../src/platform/gitNative';

const CODES = new Set(['.', 'M', 'T', 'A', 'D', 'R', 'C', 'U']);
const code = (c: string): GitStatusCode => (CODES.has(c) ? (c as GitStatusCode) : 'M');

export interface ParsedStatus {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileChange[];
}

/** `git status --porcelain=v2 -z --branch`. Records end in NUL; a rename record carries its old path in the next one. */
export function parseStatusV2(out: string): ParsedStatus {
  const st: ParsedStatus = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const recs = out.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    const kind = r[0];
    if (kind === '#') {
      const [, key, ...rest] = r.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.oid') st.head = val === '(initial)' ? null : val;
      else if (key === 'branch.head') st.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.upstream') st.upstream = val;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) [st.ahead, st.behind] = [Number(m[1]), Number(m[2])];
      }
    } else if (kind === '1') {
      // 1 XY sub mH mI mW hH hI path
      const p = nthSpace(r, 8);
      st.files.push({ path: r.slice(p + 1), index: code(r[2]), worktree: code(r[3]), untracked: false, conflicted: false });
    } else if (kind === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
      const p = nthSpace(r, 9);
      st.files.push({ path: r.slice(p + 1), origPath: recs[++i], index: code(r[2]), worktree: code(r[3]), untracked: false, conflicted: false });
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const p = nthSpace(r, 10);
      st.files.push({ path: r.slice(p + 1), index: code(r[2]), worktree: code(r[3]), untracked: false, conflicted: true });
    } else if (kind === '?') {
      // Untracked files read as added in the working tree, so lists that filter on `worktree` keep them.
      st.files.push({ path: r.slice(2), index: '.', worktree: 'A', untracked: true, conflicted: false });
    }
  }
  return st;
}

function nthSpace(s: string, n: number): number {
  let at = -1;
  for (let k = 0; k < n; k++) {
    at = s.indexOf(' ', at + 1);
    if (at < 0) return s.length;
  }
  return at;
}

/** Fields of one commit, joined by NUL; `-z` ends each commit with another NUL. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%D', '%s', '%b'].join('%x00');
const LOG_FIELDS = 11;

// An empty NUL field starts each commit because a Git path cannot be empty or contain NUL.
export const LOG_FILES_FORMAT = '%x00%H%x00%at%x00%s';

export function parseLogFiles(out: string): GitCommitFiles[] {
  const fields = out.split('\0');
  const commits: GitCommitFiles[] = [];
  let i = 0;
  while (i < fields.length) {
    if (fields[i] === '') {
      i++;
      continue;
    }
    const hash = fields[i++];
    const date = fields[i++];
    const subject = fields[i++];
    if (!/^[0-9a-f]{40,64}$/.test(hash) || !/^-?\d+$/.test(date ?? '') || subject === undefined) break;
    const paths: string[] = [];
    let first = true;
    while (i < fields.length && fields[i] !== '') {
      // Git inserts one newline before the first path; any further newlines belong to the filename.
      const p = first ? fields[i].replace(/^\n/, '') : fields[i];
      if (p && paths.length < 500) paths.push(p);
      first = false;
      i++;
    }
    commits.push({ hash, authorDate: Number(date), subject, paths });
  }
  return commits;
}

export function parseDecorations(d: string): string[] {
  const out: string[] = [];
  for (const part of d.split(', ')) {
    if (!part) continue;
    const arrow = part.indexOf(' -> ');
    if (arrow >= 0) out.push(part.slice(0, arrow), part.slice(arrow + 4));
    else out.push(part);
  }
  return out;
}

export function parseLog(out: string): GitCommit[] {
  const f = out.split('\0');
  const commits: GitCommit[] = [];
  for (let i = 0; i + LOG_FIELDS <= f.length; i += LOG_FIELDS) {
    // `git log -z` separates commits with NUL, and `--follow` output may start each record with a newline.
    const hash = f[i].replace(/^\n+/, '');
    if (!/^[0-9a-f]{7,64}$/.test(hash)) break;
    commits.push({
      hash,
      parents: f[i + 1] ? f[i + 1].split(' ') : [],
      authorName: f[i + 2],
      authorEmail: f[i + 3],
      authorDate: Number(f[i + 4]),
      committerName: f[i + 5],
      committerEmail: f[i + 6],
      committerDate: Number(f[i + 7]),
      refs: parseDecorations(f[i + 8]),
      subject: f[i + 9],
      body: f[i + 10].replace(/\n+$/, ''),
    });
  }
  return commits;
}

/** `--name-status -z` output: a status letter (with a score for R and C), then one or two paths. */
export function parseNameStatus(out: string): GitCommitFile[] {
  const f = out.split('\0');
  const files: GitCommitFile[] = [];
  for (let i = 0; i < f.length; i++) {
    const s = f[i].replace(/^\n+/, '');
    if (!s || !/^[A-Z]\d*$/.test(s)) continue;
    const letter = s[0];
    if (letter === 'R' || letter === 'C') {
      files.push({ origPath: f[i + 1], path: f[i + 2], status: code(letter) });
      i += 2;
    } else {
      files.push({ path: f[i + 1], status: code(letter === 'X' ? 'M' : letter) });
      i += 1;
    }
  }
  return files;
}

export const BRANCH_FORMAT = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(HEAD)', '%(contents:subject)', '%(committerdate:unix)'].join('%00');

export function parseBranches(out: string): GitBranch[] {
  const res: GitBranch[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [full, short, hash, upstream, track, head, subject, date] = line.split('\0');
    if (full.startsWith('refs/remotes/') && full.endsWith('/HEAD')) continue;
    const ahead = /ahead (\d+)/.exec(track ?? '');
    const behind = /behind (\d+)/.exec(track ?? '');
    res.push({
      name: short,
      remote: full.startsWith('refs/remotes/'),
      current: head === '*',
      hash,
      upstream: upstream || null,
      ahead: ahead ? Number(ahead[1]) : 0,
      behind: behind ? Number(behind[1]) : 0,
      subject: subject ?? '',
      date: Number(date) || 0,
    });
  }
  return res;
}

export const TAG_FORMAT = ['%(refname:short)', '%(objecttype)', '%(objectname)', '%(*objectname)', '%(contents:subject)', '%(creatordate:unix)'].join('%00');

export function parseTags(out: string): GitTag[] {
  const res: GitTag[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [name, type, obj, peeled, subject, date] = line.split('\0');
    const annotated = type === 'tag';
    res.push({ name, hash: annotated && peeled ? peeled : obj, annotated, subject: subject ?? '', date: Number(date) || 0 });
  }
  return res;
}

export const STASH_FORMAT = '%H%x00%gs%x00%ct';

export function parseStashes(out: string): GitStash[] {
  const res: GitStash[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [hash, subject, date] = line.split('\0');
    const m = /^(?:WIP on|On) ([^:]+): ?(.*)$/s.exec(subject ?? '');
    const branch = m && m[1] !== '(no branch)' ? m[1] : null;
    res.push({ index: res.length, hash, message: m ? m[2] : subject, branch, date: Number(date) || 0 });
  }
  return res;
}

/** `git worktree list --porcelain -z`: attribute records end in NUL and a blank record ends each worktree. */
export function parseWorktrees(out: string, currentRoot: string, same: (a: string, b: string) => boolean): GitWorktree[] {
  const res: GitWorktree[] = [];
  let cur: GitWorktree | null = null;
  for (const rec of out.split('\0')) {
    if (!rec) {
      if (cur) res.push(cur);
      cur = null;
      continue;
    }
    const sp = rec.indexOf(' ');
    const key = sp < 0 ? rec : rec.slice(0, sp);
    const val = sp < 0 ? '' : rec.slice(sp + 1);
    if (key === 'worktree') cur = { path: val, head: null, branch: null, bare: false, detached: false, locked: false, prunable: false, current: same(val, currentRoot) };
    else if (!cur) continue;
    else if (key === 'HEAD') cur.head = val;
    else if (key === 'branch') cur.branch = val.replace(/^refs\/heads\//, '');
    else if (key === 'bare') cur.bare = true;
    else if (key === 'detached') cur.detached = true;
    else if (key === 'locked') cur.locked = true;
    else if (key === 'prunable') cur.prunable = true;
  }
  if (cur) res.push(cur);
  return res;
}

/** `git blame --porcelain`: commit details appear once, at the first line that commit owns. */
export function parseBlame(out: string): GitBlameLine[] {
  const info = new Map<string, { author: string; date: number; summary: string }>();
  const res: GitBlameLine[] = [];
  const lines = out.split('\n');
  let i = 0;
  while (i < lines.length) {
    const header = lines[i];
    const m = /^([0-9a-f]{7,64}) \d+ (\d+)/.exec(header);
    if (!m) {
      i++;
      continue;
    }
    const hash = m[1];
    const line = Number(m[2]);
    const meta = info.get(hash) ?? { author: '', date: 0, summary: '' };
    i++;
    while (i < lines.length && !lines[i].startsWith('\t')) {
      const l = lines[i];
      if (l.startsWith('author ')) meta.author = l.slice(7);
      else if (l.startsWith('author-time ')) meta.date = Number(l.slice(12));
      else if (l.startsWith('summary ')) meta.summary = l.slice(8);
      i++;
    }
    i++;
    info.set(hash, meta);
    res.push({ hash, author: meta.author, date: meta.date, summary: meta.summary, line });
  }
  return res;
}
