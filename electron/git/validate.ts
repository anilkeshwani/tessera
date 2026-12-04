import path from 'node:path';
import { invalid } from './errors';

/**
 * Everything the renderer sends is checked here before it reaches an argv. Refs and names never start
 * with '-', so git cannot read them as options; paths always follow `--`.
 */

const REF_CHARS = /^[A-Za-z0-9._/@{}~^+-]+$/;

export function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw invalid(`${what} must be a string.`);
  if (v.includes('\0')) throw invalid(`${what} contains a NUL byte.`);
  return v;
}

/** An existing ref, commit or revision expression such as `HEAD~1` or `origin/main`. */
export function ref(v: unknown, what = 'Ref'): string {
  const s = str(v, what);
  if (!s || s.length > 255 || s.startsWith('-') || !REF_CHARS.test(s) || s.includes('..') || s.includes('@{-')) throw invalid(`${what} "${s.slice(0, 80)}" is not allowed.`);
  return s;
}

export function optRef(v: unknown, what = 'Ref'): string | undefined {
  return v === undefined || v === null || v === '' ? undefined : ref(v, what);
}

/** A name for a new branch, tag or remote; `git check-ref-format` runs on it as well (see `checkRefFormat`). */
export function name(v: unknown, what = 'Name'): string {
  const s = str(v, what);
  if (!s || s.length > 200 || s.startsWith('-') || !/^[A-Za-z0-9._/+-]+$/.test(s) || s.includes('..') || s.endsWith('.lock') || s.endsWith('/') || s.endsWith('.') || s === 'HEAD' || s.includes('//')) {
    throw invalid(`"${s.slice(0, 80)}" is not a valid name.`);
  }
  return s;
}

export function remoteName(v: unknown): string {
  const s = name(v, 'Remote name');
  if (s.includes('/')) throw invalid('A remote name cannot contain "/".');
  return s;
}

/** A path relative to the repository root, with forward slashes, that stays inside it. */
export function repoPath(v: unknown): string {
  const s = str(v, 'Path');
  if (!s || s.startsWith('-') || s.startsWith('/') || s.includes('\\') || /[\r\n]/.test(s)) throw invalid(`Path "${s.slice(0, 120)}" is not allowed.`);
  const norm = path.posix.normalize(s);
  if (norm === '..' || norm.startsWith('../') || norm === '.' || norm.split('/').includes('.git')) throw invalid(`Path "${s.slice(0, 120)}" is outside the repository.`);
  return norm.replace(/\/$/, '');
}

export function repoPaths(v: unknown, allowEmpty = false): string[] {
  if (!Array.isArray(v)) throw invalid('Paths must be an array.');
  if (!allowEmpty && v.length === 0) throw invalid('No paths given.');
  if (v.length > 100_000) throw invalid('Too many paths.');
  return v.map(repoPath);
}

/** Remote URLs: no option look-alikes and no `transport::address` forms, which can run commands (`ext::`). */
export function remoteUrl(v: unknown): string {
  const s = str(v, 'URL').trim();
  if (!s || s.startsWith('-') || /[\s\0]/.test(s) || /^[A-Za-z0-9+.-]+::/.test(s) || /^(ext|fd)::/i.test(s)) throw invalid('That remote URL is not allowed.');
  return s;
}

export function absPath(v: unknown, what = 'Folder'): string {
  const s = str(v, what);
  if (!path.isAbsolute(s) || s.startsWith('-')) throw invalid(`${what} must be an absolute path.`);
  return path.resolve(s);
}

export function nonNegInt(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1_000_000) throw invalid(`${what} must be a non-negative integer.`);
  return v;
}

export function optText(v: unknown, what: string, max = 1_000_000): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = str(v, what);
  if (s.length > max) throw invalid(`${what} is too long.`);
  return s;
}

export function bool(v: unknown): boolean {
  return v === true;
}

export function obj<T extends object>(v: unknown): Partial<T> {
  return v && typeof v === 'object' ? (v as Partial<T>) : {};
}
