import path from 'node:path';

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const obj = (v: unknown): Json => (isObject(v) ? v : {});
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);

const OUTPUT_LIMIT = 20_000;
const DELETION_LIMIT = 20_000;

const cut = (text: string, limit = OUTPUT_LIMIT) => (text.length > limit ? `${text.slice(0, limit)}\n... (${text.length - limit} more characters)` : text);

export interface PatchChange {
  /** Absolute. */
  path: string;
  kind: 'add' | 'update' | 'delete' | 'move';
  /** Absolute. Set for a move. */
  moveTo?: string;
  /** Unified diff hunks, without file headers. */
  diff?: string;
  /** Full text of an added file. */
  content?: string;
}

export interface ToolCall {
  name: string;
  input: Json;
}

const WRAPPED = /^(?:\/usr)?\/bin\/(?:zsh|bash|sh) -l?c (?:'([^']*)'|"([^"$`\\!]*)"|([\w./:=@%+,-]+))$/;

/**
 * The script inside Codex's `/bin/zsh -lc '...'`, only for a shell of the system and when the quotes hold
 * it literally. Anything else stays as it is, so that the user never approves a text that differs from what runs.
 */
export function plainCommand(command: string): string {
  const m = WRAPPED.exec(command);
  return (m && (m[1] ?? m[2] ?? m[3])) || command;
}

/**
 * Codex sends the old text of a deleted file where other changes carry a diff. It is cut, because the path
 * alone decides about a deletion and the text of a large file would make the request too large to ask.
 */
function deletionDiff(text: string): string {
  if (!text) return '';
  const more = text.length - DELETION_LIMIT;
  const lines = text.slice(0, DELETION_LIMIT).replace(/\n$/, '').split('\n');
  return `@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => `-${l}\n`).join('')}${more > 0 ? `\\ ... (${more} more characters)\n` : ''}`;
}

function toChange(change: Json, cwd: string): PatchChange | null {
  const kind = obj(change.kind);
  if (!str(change.path)) return null;
  const file = path.resolve(cwd, str(change.path));
  const diff = str(change.diff);
  if (kind.type === 'add') return { path: file, kind: 'add', content: diff };
  if (kind.type === 'delete') return { path: file, kind: 'delete', ...(diff ? { diff: deletionDiff(diff) } : {}) };
  if (kind.type !== 'update') return null;
  if (!str(kind.move_path)) return { path: file, kind: 'update', diff };
  const hunks = diff.endsWith(`\n\nMoved to: ${str(kind.move_path)}`) ? diff.slice(0, diff.lastIndexOf('\n\nMoved to: ')) : diff;
  return { path: file, kind: 'move', moveTo: path.resolve(cwd, str(kind.move_path)), ...(hunks.trim() ? { diff: hunks } : {}) };
}

/** Null when any change cannot be named, because the policy must see every file of a patch. */
export function patchChanges(changes: unknown, cwd: string): PatchChange[] | null {
  if (!Array.isArray(changes) || !changes.length) return null;
  const out: PatchChange[] = [];
  for (const change of changes) {
    const c = toChange(obj(change), cwd);
    if (!c) return null;
    out.push(c);
  }
  return out;
}

/** The access beyond a plain sandboxed command that a request asks for, in words, or '' when there is none. */
export function extraAccess(permissions: unknown, network?: unknown): string {
  const out: string[] = [];
  const host = obj(network);
  if (isObject(network)) out.push(`network access to ${str(host.host) || 'an unnamed host'}${str(host.protocol) ? ` over ${str(host.protocol)}` : ''}`);
  if (permissions && !isObject(permissions)) out.push('access of an unknown kind');
  for (const [key, value] of Object.entries(obj(permissions))) {
    if (value === null || value === undefined) continue;
    const p = obj(value);
    if (key === 'network') {
      if (p.enabled !== false) out.push('network access');
    } else if (key === 'fileSystem') {
      const files = [
        ...['read', 'write'].flatMap((mode) => (Array.isArray(p[mode]) ? p[mode].map((f) => `${mode} ${String(f)}`) : [])),
        ...list(p.entries).filter((e) => e.access !== 'deny').map((e) => {
          const target = obj(e.path);
          return `${str(e.access)} ${str(target.path) || str(target.pattern) || str(obj(target.value).path) || str(obj(target.value).kind) || 'files'}`;
        }),
      ];
      const unknown = Object.entries(p).some(([k, v]) => !['read', 'write', 'entries', 'globScanMaxDepth'].includes(k) && v !== null);
      if (files.length) out.push(...files);
      else if (unknown || !isObject(value)) out.push('file access');
    } else {
      out.push(key);
    }
  }
  const shown = out.slice(0, 10).join(', ');
  return cut(out.length > 10 ? `${shown} and ${out.length - 10} more` : shown, 2000);
}

/** The tool call a thread item stands for, or null when the transcript does not show it (yet). */
export function itemCall(item: Json, cwd: string): ToolCall | null {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'Bash', input: { command: plainCommand(str(item.command)), cwd: path.resolve(cwd, str(item.cwd)) } };
    case 'fileChange': {
      const changes = patchChanges(item.changes, cwd);
      return changes && { name: 'Patch', input: { changes } };
    }
    case 'webSearch': {
      const action = obj(item.action);
      const url = str(action.url) || str(item.query);
      if (action.type === 'openPage') return { name: 'WebFetch', input: { url } };
      if (action.type === 'findInPage') return { name: 'WebFetch', input: { url, pattern: str(action.pattern) } };
      const query = str(item.query) || str(action.query) || (Array.isArray(action.queries) ? action.queries.filter((q) => typeof q === 'string').join(', ') : '');
      return query ? { name: 'WebSearch', input: { query } } : null;
    }
    case 'imageView':
      return str(item.path) ? { name: 'Read', input: { file_path: path.resolve(cwd, str(item.path)) } } : null;
    default:
      return null;
  }
}

export function itemResult(item: Json, denial: string | undefined): { text: string; error: boolean } {
  if (item.status === 'declined') return { text: denial ?? 'The request was declined.', error: true };
  const failed = item.status === 'failed';
  switch (item.type) {
    case 'commandExecution': {
      const code = typeof item.exitCode === 'number' ? item.exitCode : null;
      const error = failed || (code !== null && code !== 0);
      return { text: cut(str(item.aggregatedOutput)) || (error ? `The command failed${code === null ? '' : ` with exit code ${code}`}.` : ''), error };
    }
    case 'fileChange':
      return { text: failed ? 'The patch could not be applied.' : 'The patch was applied.', error: failed };
    case 'webSearch':
      return { text: cut(list(item.results).map((r) => [str(r.title), str(r.url)].filter(Boolean).join('\n')).filter(Boolean).join('\n\n')), error: false };
    default:
      return { text: '', error: failed };
  }
}
