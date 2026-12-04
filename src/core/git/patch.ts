import type { DiffHunk, DiffLine, FileDiff } from './patchTypes';

function quotedPath(value: string): { path: string; end: number } {
  const parts: string[] = [];
  const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
  let i = 1;
  while (i < value.length && value[i] !== '"') {
    if (value[i] !== '\\') {
      const start = i;
      while (i < value.length && value[i] !== '\\' && value[i] !== '"') i++;
      parts.push(value.slice(start, i));
      continue;
    }
    i++;
    if (/[0-7]/.test(value[i] ?? '')) {
      const bytes: number[] = [];
      do {
        const start = i;
        while (i < start + 3 && /[0-7]/.test(value[i] ?? '')) i++;
        bytes.push(parseInt(value.slice(start, i), 8));
        if (value[i] !== '\\' || !/[0-7]/.test(value[i + 1] ?? '')) break;
        i++;
      } while (i < value.length);
      parts.push(new TextDecoder().decode(new Uint8Array(bytes)));
    } else {
      parts.push(escapes[value[i]] ?? value[i] ?? '');
      i++;
    }
  }
  return { path: parts.join(''), end: i + 1 };
}

function pathValue(value: string, prefixed = false): string | null {
  const path = value.startsWith('"') ? quotedPath(value).path : value.split('\t', 1)[0];
  if (path === '/dev/null') return null;
  return prefixed && (path.startsWith('a/') || path.startsWith('b/')) ? path.slice(2) : path;
}

function diffPaths(value: string): [string | null, string | null] {
  if (value.startsWith('"')) {
    const first = quotedPath(value);
    return [pathValue(value.slice(0, first.end), true), pathValue(value.slice(first.end + 1), true)];
  }
  // Git leaves spaces unquoted, including in headers for changes with no hunks.
  const middle = (value.length - 1) / 2;
  if (Number.isInteger(middle) && value[middle] === ' ' && value.slice(2, middle) === value.slice(middle + 3)) {
    return [pathValue(value.slice(0, middle), true), pathValue(value.slice(middle + 1), true)];
  }
  const quoted = value.indexOf(' "');
  const split = quoted >= 0 ? quoted : value.indexOf(' b/');
  return split < 0 ? [pathValue(value, true), pathValue(value, true)]
    : [pathValue(value.slice(0, split), true), pathValue(value.slice(split + 1), true)];
}

function newFile(oldPath: string | null, newPath: string | null): FileDiff {
  return {
    oldPath, newPath, status: 'modified', binary: false, oldMode: null, newMode: null,
    similarity: null, headerLines: [], hunks: [], additions: 0, deletions: 0,
  };
}

export function parsePatch(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let hunk: DiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  let combined = false;
  let combinedBody = false;
  let crlf = false;
  let offset = 0;
  while (offset < text.length) {
    const newline = text.indexOf('\n', offset);
    const end = newline < 0 ? text.length : newline;
    let line = text.slice(offset, end);
    offset = newline < 0 ? text.length : end + 1;
    const gitHeader = line.startsWith('diff --git ');
    const mergeHeader = line.startsWith('diff --cc ') || line.startsWith('diff --combined ');
    const unifiedHeader = line.startsWith('--- ') && (!file || (hunk
      && oldLine === hunk.oldStart + hunk.oldLines && newLine === hunk.newStart + hunk.newLines));
    if (gitHeader || mergeHeader || unifiedHeader) {
      // Structural headers reveal transport CRLF without consuming content carriage returns.
      crlf = newline >= 0 && line.endsWith('\r');
    }
    if (crlf && newline >= 0 && line.endsWith('\r')) line = line.slice(0, -1);
    if (gitHeader || mergeHeader) {
      const paths = gitHeader ? diffPaths(line.slice(11)) : [pathValue(line.slice(line.indexOf(' ', 5) + 1))];
      file = newFile(paths[0], paths[1] ?? paths[0]);
      files.push(file);
      hunk = undefined;
      combined = mergeHeader;
      combinedBody = false;
      file.headerLines.push(line);
      continue;
    }
    if (unifiedHeader) {
      const path = pathValue(line.slice(4), true);
      file = newFile(path, path);
      files.push(file);
      hunk = undefined;
    }
    if (!file) {
      continue;
    }
    if (combined) {
      if (line.startsWith('@@@')) combinedBody = true;
      if (!combinedBody) file.headerLines.push(line);
      continue;
    }
    if (file.binary) {
      file.headerLines.push(line);
      continue;
    }
    if (line.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (match) {
        hunk = {
          header: line, section: match[5], oldStart: Number(match[1]), oldLines: Number(match[2] ?? 1),
          newStart: Number(match[3]), newLines: Number(match[4] ?? 1), lines: [],
        };
        oldLine = hunk.oldStart;
        newLine = hunk.newStart;
        file.hunks.push(hunk);
      }
      continue;
    }
    if (hunk && line === '\\ No newline at end of file') {
      const previous = hunk.lines[hunk.lines.length - 1];
      if (previous) previous.noNewline = true;
      continue;
    }
    if (hunk && (oldLine < hunk.oldStart + hunk.oldLines || newLine < hunk.newStart + hunk.newLines)) {
      const marker = line[0];
      if (marker === ' ' || marker === '+' || marker === '-') {
        hunk.lines.push({
          kind: marker === '+' ? 'add' : marker === '-' ? 'del' : 'context', text: line.slice(1),
          oldLine: marker === '+' ? null : oldLine++, newLine: marker === '-' ? null : newLine++,
        });
        if (marker === '+') file.additions++;
        if (marker === '-') file.deletions++;
      }
      continue;
    }
    if (hunk) continue;
    file.headerLines.push(line);
    if (line.startsWith('--- ')) file.oldPath = pathValue(line.slice(4), true);
    else if (line.startsWith('+++ ')) file.newPath = pathValue(line.slice(4), true);
    else if (line.startsWith('new file mode ')) {
      file.status = 'added';
      file.oldPath = null;
      file.newMode = line.slice(14);
    } else if (line.startsWith('deleted file mode ')) {
      file.status = 'deleted';
      file.newPath = null;
      file.oldMode = line.slice(18);
    } else if (line.startsWith('old mode ')) file.oldMode = line.slice(9);
    else if (line.startsWith('new mode ')) file.newMode = line.slice(9);
    else if (line.startsWith('index ')) {
      const mode = / (\d{6})$/.exec(line)?.[1];
      if (mode) file.oldMode = file.newMode = mode;
    } else if (line.startsWith('similarity index ')) file.similarity = parseInt(line.slice(17), 10);
    else if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.oldPath = pathValue(line.slice(12));
    } else if (line.startsWith('rename to ')) {
      file.status = 'renamed';
      file.newPath = pathValue(line.slice(10));
    } else if (line.startsWith('copy from ')) {
      file.status = 'copied';
      file.oldPath = pathValue(line.slice(10));
    } else if (line.startsWith('copy to ')) {
      file.status = 'copied';
      file.newPath = pathValue(line.slice(8));
    } else if (line === 'GIT binary patch' || (line.startsWith('Binary files ') && line.endsWith(' differ'))) {
      file.binary = true;
    }
    if (file.oldPath === null) file.status = 'added';
    else if (file.newPath === null) file.status = 'deleted';
    else if (file.oldMode && file.newMode && file.oldMode.slice(0, 3) !== file.newMode.slice(0, 3)) file.status = 'type-changed';
  }
  return files;
}

function renderLines(lines: DiffLine[]): string[] {
  const result: string[] = [];
  for (const line of lines) {
    result.push((line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ') + line.text);
    if (line.noNewline) result.push('\\ No newline at end of file');
  }
  return result;
}

export function buildHunkPatch(file: FileDiff, hunkIndex: number): string {
  const hunk = file.hunks[hunkIndex];
  if (!hunk || file.binary) return '';
  return [...file.headerLines, hunk.header, ...renderLines(hunk.lines), ''].join('\n');
}

function quotePath(path: string): string {
  return '"' + path.replace(/[\\"\x00-\x1f\x7f]/g, (char) => {
    if (char === '\\' || char === '"') return '\\' + char;
    return '\\' + char.charCodeAt(0).toString(8).padStart(3, '0');
  }) + '"';
}

export function buildLinesPatch(file: FileDiff, hunkIndex: number, lineIndexes: number[], reverse: boolean): string {
  const hunk = file.hunks[hunkIndex];
  if (!hunk || file.binary) return '';
  const selected = new Set(lineIndexes);
  const lines: DiffLine[] = [];
  let changed = false;
  let oldCount = 0;
  let newCount = 0;
  for (let i = 0; i < hunk.lines.length; i++) {
    const line = hunk.lines[i];
    let kind = line.kind;
    if (kind !== 'context') {
      if (selected.has(i)) changed = true;
      else if (kind === (reverse ? 'del' : 'add')) continue;
      else kind = 'context';
    }
    lines.push(kind === line.kind ? line : { ...line, kind });
    if (kind !== 'add') oldCount++;
    if (kind !== 'del') newCount++;
  }
  if (!changed) return '';

  let headers = file.headerLines;
  // A partial deletion leaves a file behind; reversing part of an addition does too.
  if ((file.newPath === null && newCount > 0) || (file.oldPath === null && oldCount > 0)) {
    const path = file.oldPath ?? file.newPath!;
    headers = headers.filter((line) => !/^(?:new file mode |deleted file mode |index |--- |\+\+\+ )/.test(line));
    headers = [...headers, '--- ' + quotePath('a/' + path), '+++ ' + quotePath('b/' + path)];
  }

  // Only the application side retains offsets introduced by other hunks in the source diff.
  const anchor = reverse ? hunk.newStart + (hunk.newLines === 0 ? 1 : 0)
    : hunk.oldStart + (hunk.oldLines === 0 ? 1 : 0);
  const oldStart = oldCount === 0 ? anchor - 1 : anchor;
  const newStart = newCount === 0 ? anchor - 1 : anchor;
  const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${hunk.section}`;
  return [...headers, header, ...renderLines(lines), ''].join('\n');
}
