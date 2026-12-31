import { isObject, type Json, list, str } from './json';

/** What ACP reports about one tool call, merged over its updates or from a permission request alone. */
export interface AcpCall {
  /** The agent's own name of the tool, when it gives one. */
  name: string;
  /** ACP's tool kind: read, edit, delete, search, execute, fetch and others. */
  kind: string;
  title: string;
  raw: Json;
  content: unknown;
}

/** A call under the tool names of Claude Code, which the app's policy and transcript know. */
export interface NamedTool {
  name: string;
  input: Json;
}

/** `vault`: a call to the app's own MCP server, which is shown when it arrives there. `hidden`: a lookup inside the agent that needs no approval. */
export type DescribedTool = NamedTool | 'vault' | 'hidden';

/** Text fields of a shell call that the command line does not need to show. */
const SHELL_FIELDS = new Set(['variant', 'command', 'description']);

const GREP_FIELDS = new Set(['variant', 'pattern', 'path', 'glob']);
/** Options of a text search that narrow it or change how matches are shown, so none lets it reach more. */
const isGrepOption = (key: string, v: unknown): boolean => {
  if (/^(?:-[ABC]|offset|head_limit)$/.test(key)) return typeof v === 'number';
  if (/^(?:-i|multiline)$/.test(key)) return typeof v === 'boolean';
  return /^(?:type|output_mode)$/.test(key) && typeof v === 'string' && /^\w+$/.test(v);
};
const isFilled = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== false;
/** Whether `fields` hold text or nothing and no other field is filled. */
export const hasOnlyTexts = (raw: Json, fields: Set<string>) =>
  Object.entries(raw).every(([k, v]) => (fields.has(k) ? v === undefined || v === null || typeof v === 'string' : !isFilled(v)));

const PATH_FIELDS = ['file_path', 'target_file', 'path'];
const pathOf = (raw: Json) => PATH_FIELDS.map((k) => str(raw[k])).find(Boolean) ?? '';

const READ_FIELDS = new Set(['variant', ...PATH_FIELDS, 'offset', 'limit']);
const EDIT_FIELDS = new Set(['variant', ...PATH_FIELDS, 'old_string', 'new_string', 'replace_all']);
const WRITE_FIELDS = new Set(['variant', ...PATH_FIELDS, 'content']);
/** Of a deletion, and of an edit whose change is only in the diff. */
const PATH_ONLY_FIELDS = new Set(['variant', ...PATH_FIELDS]);

/** Whether the input names one path and fills no field but `fields`. The agent could go by whatever a mapped call leaves out. */
function isPlainFileInput(raw: Json, fields: Set<string>): boolean {
  const readable = Object.entries(raw).every(([k, v]) => (PATH_ONLY_FIELDS.has(k) ? v === undefined || v === null || typeof v === 'string' : fields.has(k) || !isFilled(v)));
  return readable && new Set(PATH_FIELDS.map((k) => raw[k]).filter(isFilled)).size <= 1;
}

/** A read whose path was given as empty text. */
export const isEmptyRead = (tool: DescribedTool) => typeof tool === 'object' && tool.name === 'Read' && tool.input.file_path === '';

function edit(raw: Json, content: unknown): NamedTool | null {
  const file_path = pathOf(raw);
  if (file_path && typeof raw.old_string === 'string' && typeof raw.new_string === 'string') {
    if (!isPlainFileInput(raw, EDIT_FIELDS) || (isFilled(raw.replace_all) && raw.replace_all !== true)) return null;
    return { name: 'Edit', input: { file_path, old_string: raw.old_string, new_string: raw.new_string, ...(raw.replace_all === true ? { replace_all: true } : {}) } };
  }
  if (file_path && typeof raw.content === 'string') return isPlainFileInput(raw, WRITE_FIELDS) ? { name: 'Write', input: { file_path, content: raw.content } } : null;
  const diffs = list(content).filter((c) => c.type === 'diff');
  const [diff] = diffs;
  if (diffs.length !== 1 || !str(diff.path) || typeof diff.newText !== 'string') return null;
  if (!isPlainFileInput(raw, PATH_ONLY_FIELDS) || (file_path && file_path !== diff.path)) return null;
  return typeof diff.oldText === 'string' && diff.oldText
    ? { name: 'Edit', input: { file_path: diff.path, old_string: diff.oldText, new_string: diff.newText } }
    : { name: 'Write', input: { file_path: diff.path, content: diff.newText } };
}

function shell(raw: Json): NamedTool | null {
  if (!str(raw.command)) return null;
  // The approval prompt shows only the command, so one that also names a folder, say, must not pass as plain Bash.
  const extra = Object.entries(raw).some(([k, v]) => !SHELL_FIELDS.has(k) && (typeof v === 'string' ? v !== '' : typeof v === 'object' && v !== null));
  if (extra) return null;
  return { name: 'Bash', input: { command: raw.command, ...(str(raw.description) ? { description: raw.description } : {}) } };
}

/** Maps by ACP's standard fields. Null when they do not say enough. */
export function byKind({ kind, title, raw, content }: AcpCall): NamedTool | null {
  switch (kind) {
    case 'read': {
      if (!isPlainFileInput(raw, READ_FIELDS) || [raw.offset, raw.limit].some((v) => isFilled(v) && typeof v !== 'number')) return null;
      const ranged = Object.fromEntries(['offset', 'limit'].flatMap((k) => (typeof raw[k] === 'number' ? [[k, raw[k]]] : [])));
      const file_path = pathOf(raw);
      return file_path || PATH_FIELDS.some((k) => raw[k] === '') ? { name: 'Read', input: { file_path, ...ranged } } : null;
    }
    case 'edit':
      return edit(raw, content);
    case 'delete':
      return pathOf(raw) && isPlainFileInput(raw, PATH_ONLY_FIELDS) ? { name: 'Delete', input: { file_path: pathOf(raw) } } : null;
    case 'execute':
      return shell(raw);
    case 'fetch': {
      const url = str(raw.url) || (/^https?:\/\/\S+$/.test(title) ? title : '');
      return url ? { name: 'WebFetch', input: { url } } : null;
    }
    case 'search':
      return str(raw.pattern) && hasOnlyTexts(Object.fromEntries(Object.entries(raw).filter(([k, v]) => !isGrepOption(k, v))), GREP_FIELDS) ? { name: 'Grep', input: { pattern: raw.pattern, ...(str(raw.path) ? { path: raw.path } : {}), ...(str(raw.glob) ? { glob: raw.glob } : {}) } } : null;
    default:
      return null;
  }
}

/** Text of a finished call, as its content blocks hold it. */
export const contentText = (content: unknown): string =>
  list(content)
    .filter((c) => c.type === 'content' && isObject(c.content))
    .map((c) => str((c.content as Json).text))
    .join('\n');
