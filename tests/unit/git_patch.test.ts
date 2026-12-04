// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildHunkPatch, buildLinesPatch, parsePatch } from '@/core/git/patch';

function patch(body: string[], headers: string[] = []): string {
  return ['diff --git a/note.md b/note.md', ...headers, '--- a/note.md', '+++ b/note.md', ...body, ''].join('\n');
}

const replacement = patch(['@@ -1,4 +1,4 @@ heading', ' first', '-old', '-other', '+new', '+another', ' last']);

describe('parsePatch', () => {
  it('handles empty input and ignores preambles', () => {
    expect(parsePatch('')).toEqual([]);
    expect(parsePatch('unrelated\n')).toEqual([]);
    expect(parsePatch('preamble\n' + replacement)).toHaveLength(1);
  });

  it('parses positions, sections, counts and headers', () => {
    const [file] = parsePatch(replacement);
    expect(file).toMatchObject({ oldPath: 'note.md', newPath: 'note.md', status: 'modified', additions: 2, deletions: 2, binary: false });
    expect(file.headerLines).toEqual(['diff --git a/note.md b/note.md', '--- a/note.md', '+++ b/note.md']);
    expect(file.hunks[0]).toMatchObject({ header: '@@ -1,4 +1,4 @@ heading', section: ' heading', oldStart: 1, oldLines: 4, newStart: 1, newLines: 4 });
    expect(file.hunks[0].lines).toEqual([
      { kind: 'context', text: 'first', oldLine: 1, newLine: 1 },
      { kind: 'del', text: 'old', oldLine: 2, newLine: null },
      { kind: 'del', text: 'other', oldLine: 3, newLine: null },
      { kind: 'add', text: 'new', oldLine: null, newLine: 2 },
      { kind: 'add', text: 'another', oldLine: null, newLine: 3 },
      { kind: 'context', text: 'last', oldLine: 4, newLine: 4 },
    ]);
  });

  it('handles omitted counts, empty lines and content resembling headers', () => {
    const [file] = parsePatch(patch(['@@ -1 +1 @@', '--- old', '+++ new', '@@ -8,0 +9,2 @@', '+', '+diff --git a/x b/x']));
    expect(file.hunks[0]).toMatchObject({ oldLines: 1, newLines: 1 });
    expect(file.hunks[0].lines.map((line) => line.text)).toEqual(['-- old', '++ new']);
    expect(file.hunks[1]).toMatchObject({ oldStart: 8, oldLines: 0, newStart: 9, newLines: 2 });
    expect(file.hunks[1].lines.map((line) => line.text)).toEqual(['', 'diff --git a/x b/x']);
  });

  it('accepts unified diffs without Git headers', () => {
    const files = parsePatch([
      '--- a/first\t2026-01-01', '+++ b/first\t2026-01-02', '@@ -1 +1 @@', '-old', '+new',
      '--- /dev/null', '+++ b/second', '@@ -0,0 +1 @@', '+added', '',
    ].join('\n'));
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ oldPath: 'first', newPath: 'first', status: 'modified' });
    expect(files[1]).toMatchObject({ oldPath: null, newPath: 'second', status: 'added', additions: 1 });
  });

  it.each(['old', 'new', 'both', 'context'])('retains no-newline markers on %s lines', (side) => {
    const body = ['@@ -1,2 +1,2 @@', '-old'];
    if (side === 'old' || side === 'both') body.push('\\ No newline at end of file');
    body.push('+new');
    if (side === 'new' || side === 'both') body.push('\\ No newline at end of file');
    body.push(' tail');
    if (side === 'context') body.push('\\ No newline at end of file');
    const source = patch(body).trimEnd();
    const [file] = parsePatch(source);
    expect(file.hunks[0].lines.map((line) => !!line.noNewline)).toEqual([
      side === 'old' || side === 'both', side === 'new' || side === 'both', side === 'context',
    ]);
    expect(buildHunkPatch(file, 0)).toBe(source + '\n');
  });

  it.each([false, true])('preserves content CR with transport CRLF=%s', (transport) => {
    const source = patch(['@@ -1,3 +1,3 @@', ' first\r', '-old\r', '+new\r', ' tail\r\r']);
    const [file] = parsePatch(transport ? source.replaceAll('\n', '\r\n') : source);
    expect(file.hunks[0].lines.map((line) => line.text)).toEqual(['first\r', 'old\r', 'new\r', 'tail\r\r']);
    expect(buildHunkPatch(file, 0)).toBe(source);
    const [lfFile] = parsePatch(transport ? replacement.replaceAll('\n', '\r\n') : replacement);
    expect(buildHunkPatch(lfFile, 0)).toBe(replacement);
  });

  it('parses added and deleted files with null paths', () => {
    const source = [
      'diff --git a/new b/new', 'new file mode 100644', 'index 0000000..1234567', '--- /dev/null', '+++ b/new', '@@ -0,0 +1 @@', '+new',
      'diff --git a/old b/old', 'deleted file mode 100755', 'index 1234567..0000000', '--- a/old', '+++ /dev/null', '@@ -1 +0,0 @@', '-old', '',
    ].join('\n');
    const files = parsePatch(source);
    expect(files[0]).toMatchObject({ oldPath: null, newPath: 'new', status: 'added', oldMode: null, newMode: '100644', additions: 1 });
    expect(files[1]).toMatchObject({ oldPath: 'old', newPath: null, status: 'deleted', oldMode: '100755', newMode: null, deletions: 1 });
  });

  it.each([false, true])('parses renames with edits=%s', (edited) => {
    const lines = ['diff --git a/old name b/new name', `similarity index ${edited ? 80 : 100}%`, 'rename from old name', 'rename to new name'];
    if (edited) lines.push('index 1234567..abcdef0 100644', '--- a/old name', '+++ b/new name', '@@ -1 +1 @@', '-old', '+new');
    const [file] = parsePatch(lines.join('\n') + '\n');
    expect(file).toMatchObject({ oldPath: 'old name', newPath: 'new name', status: 'renamed', similarity: edited ? 80 : 100 });
    expect(file.hunks).toHaveLength(edited ? 1 : 0);
  });

  it('parses copies, mode changes and type changes', () => {
    const files = parsePatch([
      'diff --git a/source b/copy', 'similarity index 100%', 'copy from source', 'copy to copy',
      'diff --git a/name b/with spaces b/name b/with spaces', 'old mode 100644', 'new mode 100755',
      'diff --git a/link b/link', 'old mode 100644', 'new mode 120000', '',
    ].join('\n'));
    expect(files[0]).toMatchObject({ oldPath: 'source', newPath: 'copy', status: 'copied', similarity: 100, hunks: [] });
    expect(files[1]).toMatchObject({ oldPath: 'name b/with spaces', newPath: 'name b/with spaces', status: 'modified', oldMode: '100644', newMode: '100755', hunks: [] });
    expect(files[2]).toMatchObject({ status: 'type-changed', oldMode: '100644', newMode: '120000', hunks: [] });
    expect(parsePatch(patch(['@@ -1 +1 @@', '-old', '+new'], ['index 1234567..abcdef0 100644']))[0]).toMatchObject({ oldMode: '100644', newMode: '100644' });
  });

  it('decodes quoted paths and octal UTF-8 bytes', () => {
    const path = String.raw`name with\t\"quotes\"\\\303\251\360\237\230\200.md`;
    const [file] = parsePatch([
      `diff --git "a/${path}" "b/${path}"`, 'old mode 100644', 'new mode 100755', '',
    ].join('\n'));
    expect(file.oldPath).toBe('name with\t"quotes"\\é😀.md');
    expect(file.newPath).toBe(file.oldPath);
    const [rename] = parsePatch([
      'diff --git a/old name "b/new\\tname"', 'similarity index 100%', 'rename from old name', 'rename to "new\\tname"', '',
    ].join('\n'));
    expect(rename).toMatchObject({ oldPath: 'old name', newPath: 'new\tname', status: 'renamed' });
  });

  it.each(['Binary files a/image b/image differ', 'GIT binary patch\nliteral 3\nKcmZQzWC8#H2mk;8\n\nliteral 0\nHcmV?d00001\n'])('skips binary bodies: %s', (body) => {
    const files = parsePatch('diff --git a/image b/image\nindex 1234567..abcdef0 100644\n' + body + '\n' + replacement);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ oldPath: 'image', newPath: 'image', binary: true, hunks: [], additions: 0, deletions: 0 });
    expect(files[1].hunks).toHaveLength(1);
    expect(buildHunkPatch(files[0], 0)).toBe('');
  });

  it.each(['cc', 'combined'])('skips combined merge diffs using --%s', (kind) => {
    const files = parsePatch([
      `diff --${kind} "merge\\tfile"`, 'index 1234567,abcdef0..9876543', '--- a/merge', '+++ b/merge',
      '@@@ -1,2 -1,2 +1,2 @@@', ' -parent', '- parent', '++merged', replacement,
    ].join('\n'));
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ oldPath: 'merge\tfile', newPath: 'merge\tfile', hunks: [], additions: 0, deletions: 0 });
    expect(files[0].headerLines).toHaveLength(4);
    expect(files[1].hunks).toHaveLength(1);
  });

  it('parses a multi-megabyte hunk without splitting the whole input', () => {
    const count = 50_000;
    const content = 'x'.repeat(80);
    const [file] = parsePatch(patch([`@@ -0,0 +1,${count} @@`, ('+' + content + '\n').repeat(count).slice(0, -1)]));
    expect(file.additions).toBe(count);
    expect(file.hunks[0].lines[count - 1]).toMatchObject({ text: content, newLine: count });
  });
});

describe('patch builders', () => {
  it('builds exactly one hunk', () => {
    const source = patch(['@@ -1 +1 @@', '-old', '+new', '@@ -20 +20 @@', '-other', '+another']);
    const [file] = parsePatch(source);
    expect(buildHunkPatch(file, 1)).toBe(patch(['@@ -20 +20 @@', '-other', '+another']));
    expect(buildHunkPatch(file, -1)).toBe('');
    expect(buildHunkPatch(file, 2)).toBe('');
  });

  it.each([false, true])('selects changes with reverse=%s without mutating the parsed file', (reverse) => {
    const [file] = parsePatch(replacement);
    const original = structuredClone(file);
    expect(buildLinesPatch(file, 0, [3, 1, 1, 0, -1, 999], reverse)).toBe(patch([
      '@@ -1,4 +1,4 @@ heading', ' first', '-old', ...(reverse ? [] : [' other']), '+new', ...(reverse ? [' another'] : []), ' last',
    ]));
    expect(file).toEqual(original);
    expect(buildLinesPatch(file, 0, [], reverse)).toBe('');
    expect(buildLinesPatch(file, 0, [0, -1, 999], reverse)).toBe('');
    expect(buildLinesPatch(file, 99, [1], reverse)).toBe('');
  });

  it('anchors a selected later hunk to the side being applied', () => {
    const [file] = parsePatch(patch(['@@ -10,2 +12,2 @@', '-old', '+new', ' tail']));
    expect(buildLinesPatch(file, 0, [0, 1], false)).toContain('@@ -10,2 +10,2 @@');
    expect(buildLinesPatch(file, 0, [0, 1], true)).toContain('@@ -12,2 +12,2 @@');
  });
});

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const gitProbe = spawnSync('git', ['--version'], { env: gitEnv });
const gitAvailable = !gitProbe.error && gitProbe.status === 0;
const repos: string[] = [];

function git(repo: string, args: string[], input?: string): string {
  return execFileSync('git', [
    '-c', 'user.name=Tessera Test', '-c', 'user.email=tessera@example.invalid',
    '-c', 'core.autocrlf=false', '-c', 'core.quotePath=true', '-c', 'commit.gpgSign=false',
    ...args,
  ], { cwd: repo, env: gitEnv, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function repoWith(content: string, path = 'note.md'): string {
  const repo = mkdtempSync(join(tmpdir(), 'tessera-git-patch-'));
  repos.push(repo);
  git(repo, ['init', '--quiet']);
  writeFileSync(join(repo, path), content);
  git(repo, ['add', '--', path]);
  git(repo, ['commit', '--quiet', '-m', 'Create synthetic fixture']);
  return repo;
}

function diff(repo: string, cached = false): string {
  return git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...(cached ? ['--cached'] : [])]);
}

function apply(repo: string, text: string, reverse = false): void {
  git(repo, ['apply', '--cached', '--recount', ...(reverse ? ['-R'] : []), '-'], text);
}

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

describe.skipIf(!gitAvailable)('real Git round trips', () => {
  it.each([0, 1])('stages only hunk %s of a two-hunk file', (index) => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const repo = repoWith(lines.join('\n') + '\n');
    const edited = [...lines];
    edited.splice(2, 1, 'changed first', 'extra first');
    edited[25] = 'changed second';
    writeFileSync(join(repo, 'note.md'), edited.join('\n') + '\n');
    const [file] = parsePatch(diff(repo));
    expect(file.hunks).toHaveLength(2);
    apply(repo, buildHunkPatch(file, index));
    const [staged] = parsePatch(diff(repo, true));
    expect(staged.hunks).toHaveLength(1);
    expect(staged.hunks[0].lines.map(({ kind, text, noNewline }) => ({ kind, text, noNewline })))
      .toEqual(file.hunks[index].lines.map(({ kind, text, noNewline }) => ({ kind, text, noNewline })));
    const expected = [...lines];
    if (index === 0) expected.splice(2, 1, 'changed first', 'extra first');
    else expected[24] = 'changed second';
    expect(git(repo, ['show', ':note.md'])).toBe(expected.join('\n') + '\n');
    expect(staged.hunks[0].oldStart).toBe(file.hunks[index].oldStart);
  });

  it.each([false, true])('applies selected lines with reverse=%s', (reverse) => {
    const repo = repoWith('first\nold\nother\nlast\n');
    writeFileSync(join(repo, 'note.md'), 'first\nnew\nanother\nlast\n');
    if (reverse) git(repo, ['add', '.']);
    const [file] = parsePatch(diff(repo, reverse));
    const indexes = file.hunks[0].lines.flatMap((line, i) => line.text === 'old' || line.text === 'new' ? [i] : []);
    apply(repo, buildLinesPatch(file, 0, indexes, reverse), reverse);
    expect(git(repo, ['show', ':note.md'])).toBe(reverse ? 'first\nold\nanother\nlast\n' : 'first\nother\nnew\nlast\n');
  });

  it.each([['old', 'new'], ['old', 'new\n'], ['old\n', 'new'], ['old\ntail', 'new\ntail']])('round-trips missing trailing newlines: %j to %j', (before, after) => {
    const repo = repoWith(before);
    writeFileSync(join(repo, 'note.md'), after);
    const [file] = parsePatch(diff(repo));
    apply(repo, buildHunkPatch(file, 0));
    expect(git(repo, ['show', ':note.md'])).toBe(after);
    const [staged] = parsePatch(diff(repo, true));
    const indexes = staged.hunks[0].lines.flatMap((line, i) => line.kind === 'context' ? [] : [i]);
    apply(repo, buildLinesPatch(staged, 0, indexes, true), true);
    expect(diff(repo, true)).toBe('');
  });

  it.each([false, true])('round-trips CRLF content with transport CRLF=%s', (transport) => {
    const repo = repoWith('first\r\nold\r\ntail\r');
    writeFileSync(join(repo, 'note.md'), 'first\r\nnew\r\ntail\r');
    const source = diff(repo);
    const [file] = parsePatch(transport ? source.replaceAll('\n', '\r\n') : source);
    apply(repo, buildHunkPatch(file, 0));
    expect(git(repo, ['show', ':note.md'])).toBe('first\r\nnew\r\ntail\r');
  });

  it.each([
    [false, 'old', 'first\n'], [false, 'new', 'first\noldnew'],
    [true, 'old', 'first\noldnew'], [true, 'new', 'first\n'],
  ] as const)('preserves absent newlines when selecting one EOF side: reverse=%s, line=%s', (reverse, selected, expected) => {
    const repo = repoWith('first\nold');
    writeFileSync(join(repo, 'note.md'), 'first\nnew');
    if (reverse) git(repo, ['add', '.']);
    const [file] = parsePatch(diff(repo, reverse));
    const index = file.hunks[0].lines.findIndex((line) => line.text === selected);
    apply(repo, buildLinesPatch(file, 0, [index], reverse), reverse);
    expect(git(repo, ['show', ':note.md'])).toBe(expected);
  });

  it.each([false, true])('selects a later hunk after earlier line count changes with reverse=%s', (reverse) => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const before = lines.join('\n') + '\n';
    const repo = repoWith(before);
    const edited = [...lines];
    edited.splice(2, 1, 'changed first', 'extra first');
    edited[25] = 'changed second';
    writeFileSync(join(repo, 'note.md'), edited.join('\n') + '\n');
    if (reverse) git(repo, ['add', '.']);
    const [file] = parsePatch(diff(repo, reverse));
    const indexes = file.hunks[1].lines.flatMap((line, i) => line.kind === 'context' ? [] : [i]);
    apply(repo, buildLinesPatch(file, 1, indexes, reverse), reverse);
    const expected = reverse ? edited : lines;
    expected[reverse ? 25 : 24] = reverse ? 'line 25' : 'changed second';
    expect(git(repo, ['show', ':note.md'])).toBe(expected.join('\n') + '\n');
  });

  it.each(['space name.md', 'café 日本語.md', 'tab\tquote"slash\\é.md'])('round-trips the path %j', (path) => {
    const repo = repoWith('old\n', path);
    writeFileSync(join(repo, path), 'new\n');
    const [file] = parsePatch(diff(repo));
    expect(file.oldPath).toBe(path);
    expect(file.newPath).toBe(path);
    apply(repo, buildHunkPatch(file, 0));
    expect(git(repo, ['show', ':' + path])).toBe('new\n');
  });

  it.each([false, true])('stages part of a new file with missing final newline=%s', (noNewline) => {
    const repo = repoWith('base\n');
    const content = 'one\ntwo\nthree' + (noNewline ? '' : '\n');
    writeFileSync(join(repo, 'added.md'), content);
    git(repo, ['add', '--intent-to-add', 'added.md']);
    const [file] = parsePatch(diff(repo));
    expect(file.status).toBe('added');
    const built = buildLinesPatch(file, 0, [1, 2], false);
    expect(built).toContain('@@ -0,0 +1,2 @@');
    apply(repo, built);
    expect(git(repo, ['show', ':added.md'])).toBe('two\nthree' + (noNewline ? '' : '\n'));
  });

  it.each(['space café.md', 'tab\tquote"é.md'])('unstages part of a new file at %j', (path) => {
    const repo = repoWith('base\n');
    writeFileSync(join(repo, path), 'one\ntwo\nthree\n');
    git(repo, ['add', '.']);
    const [file] = parsePatch(diff(repo, true));
    apply(repo, buildLinesPatch(file, 0, [1], true), true);
    expect(git(repo, ['show', ':' + path])).toBe('one\nthree\n');
  });

  it.each([false, true])('applies part of a deleted file with reverse=%s', (reverse) => {
    const repo = repoWith('one\ntwo\nthree\n');
    rmSync(join(repo, 'note.md'));
    if (reverse) git(repo, ['add', '.']);
    const [file] = parsePatch(diff(repo, reverse));
    apply(repo, buildLinesPatch(file, 0, [1], reverse), reverse);
    expect(git(repo, ['show', ':note.md'])).toBe(reverse ? 'two\n' : 'one\nthree\n');
  });

  it('stages an edited rename', () => {
    const repo = repoWith('one\ntwo\nthree\nfour\nfive\n', 'old name.md');
    renameSync(join(repo, 'old name.md'), join(repo, 'new café.md'));
    writeFileSync(join(repo, 'new café.md'), 'one\nTWO\nthree\nfour\nfive\n');
    git(repo, ['add', '.']);
    const source = diff(repo, true);
    const [file] = parsePatch(source);
    expect(file.status).toBe('renamed');
    git(repo, ['reset', '--quiet', 'HEAD']);
    apply(repo, buildHunkPatch(file, 0));
    expect(diff(repo, true)).toBe(source);
  });
});
