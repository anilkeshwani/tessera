type Json = Record<string, unknown>;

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

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);

const MCP_SEPARATOR = '__';
/** Text fields of a shell call that the command line does not need to show. */
const SHELL_FIELDS = new Set(['variant', 'command', 'description']);

/** All fields of a search for file names. */
const GLOB_FIELDS = new Set(['variant', 'target_directory', 'path', 'glob_pattern', 'pattern']);
const isFilled = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== false;

const pathOf = (raw: Json) => str(raw.file_path) || str(raw.target_file) || str(raw.path);

function edit(raw: Json, content: unknown): NamedTool | null {
  const file_path = pathOf(raw);
  if (file_path && typeof raw.old_string === 'string' && typeof raw.new_string === 'string') {
    return { name: 'Edit', input: { file_path, old_string: raw.old_string, new_string: raw.new_string, ...(raw.replace_all === true ? { replace_all: true } : {}) } };
  }
  if (file_path && typeof raw.content === 'string') return { name: 'Write', input: { file_path, content: raw.content } };
  const diffs = list(content).filter((c) => c.type === 'diff');
  const [diff] = diffs;
  if (diffs.length !== 1 || !str(diff.path) || typeof diff.newText !== 'string') return null;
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
function byKind({ kind, title, raw, content }: AcpCall): NamedTool | null {
  switch (kind) {
    case 'read': {
      const ranged = Object.fromEntries(['offset', 'limit'].flatMap((k) => (typeof raw[k] === 'number' ? [[k, raw[k]]] : [])));
      return pathOf(raw) ? { name: 'Read', input: { file_path: pathOf(raw), ...ranged } } : null;
    }
    case 'edit':
      return edit(raw, content);
    case 'delete':
      return pathOf(raw) ? { name: 'Delete', input: { file_path: pathOf(raw) } } : null;
    case 'execute':
      return shell(raw);
    case 'fetch': {
      const url = str(raw.url) || (/^https?:\/\/\S+$/.test(title) ? title : '');
      return url ? { name: 'WebFetch', input: { url } } : null;
    }
    case 'search':
      // Left out, a glob or folder of another type would hide what is searched.
      if ([raw.path, raw.glob].some((v) => v !== undefined && v !== null && typeof v !== 'string')) return null;
      if (isFilled(raw.target_directory) || isFilled(raw.glob_pattern)) return null;
      return str(raw.pattern) ? { name: 'Grep', input: { pattern: raw.pattern, ...(str(raw.path) ? { path: raw.path } : {}), ...(str(raw.glob) ? { glob: raw.glob } : {}) } } : null;
    default:
      return null;
  }
}

/**
 * A search for file names. The pattern and the folder have other names in some of Grok's toolsets. Null when
 * the mapped call would hide a part of the input, because Grok could go by that part.
 */
function globSearch(raw: Json): NamedTool | null {
  const readable = Object.entries(raw).every(([k, v]) => (GLOB_FIELDS.has(k) ? v === undefined || v === null || typeof v === 'string' : !isFilled(v)));
  const differ = (a: unknown, b: unknown) => str(a) !== '' && str(b) !== '' && a !== b;
  if (!readable || differ(raw.target_directory, raw.path) || differ(raw.glob_pattern, raw.pattern)) return null;
  const path = str(raw.target_directory) || str(raw.path);
  const pattern = str(raw.glob_pattern) || str(raw.pattern) || path;
  return pattern ? { name: 'Glob', input: { pattern, ...(path ? { path } : {}) } } : null;
}

/** ACP kinds of Grok's tools: the first report of a call leaves the kind out. */
const GROK_KINDS: Record<string, string> = {
  read_file: 'read',
  write: 'edit',
  search_replace: 'edit',
  Delete: 'delete',
  run_terminal_command: 'execute',
  web_fetch: 'fetch',
  grep: 'search',
};

/** Allows only what a search for tool definitions needs, so that no path, command or URL passes unseen. */
const isToolLookup = ({ name, raw }: AcpCall) =>
  name === 'search_tool' &&
  Object.entries(raw).every(([key, value]) => {
    if (key === 'query') return typeof value === 'string' && !/:\/\/|^\s*[~/\\]/.test(value);
    return key === 'variant' ? value === 'SearchTool' : key === 'limit' && (value === null || typeof value === 'number');
  });

/** Kinds of calls that do something themselves, so none is a call to an MCP server. */
const ACTING_KINDS = new Set(['execute', 'edit', 'delete', 'move', 'read', 'fetch', 'search']);
const ACTING_FIELDS = ['command', 'file_path', 'path', 'url'];

/**
 * A vault call is allowed without a question, so only Grok's own name of the tool counts. The model has a say in
 * the title and the input.
 */
const isVaultCall = ({ name, kind, raw }: AcpCall, server: string) =>
  name === 'use_tool' && str(raw.tool_name).startsWith(server + MCP_SEPARATOR) && !ACTING_KINDS.has(kind.toLowerCase()) && !ACTING_FIELDS.some((f) => f in raw);

/** `server` is the name of the app's MCP server in the session. */
export const describeGrokTool = (server: string) => (call: AcpCall): DescribedTool => {
  const { name, title, raw } = call;
  // Grok looks up the definitions of its lazily loaded tools with a tool of its own.
  if (isToolLookup(call)) return 'hidden';
  if (isVaultCall(call, server)) return 'vault';
  if (name === 'web_search' && str(raw.query)) return { name: 'WebSearch', input: { query: raw.query } };
  const mapped = name.toLowerCase() === 'glob' ? globSearch(raw) : byKind({ ...call, kind: call.kind || GROK_KINDS[name] || '' });
  return mapped ?? { name: 'Grok', input: { ...(title ? { title } : {}), ...raw } };
};

/** Text of a finished call. Grok reports some results only in `rawOutput`, in a shape of each tool's own. */
export function resultText(content: unknown, rawOutput: unknown): string {
  const text = list(content)
    .filter((c) => c.type === 'content' && isObject(c.content))
    .map((c) => str((c.content as Json).text))
    .join('\n');
  if (text || !isObject(rawOutput)) return text;
  const edits = isObject(rawOutput.EditsApplied) ? rawOutput.EditsApplied : {};
  const folder = isObject(rawOutput.Content) ? rawOutput.Content : {};
  const matches = list(rawOutput.file_matches).flatMap((f) => list(f.matches).map((m) => `${str(f.path)}:${String(m.line_number)}:${str(m.content)}`));
  return str(edits.tool_output_for_prompt) || str(rawOutput.output_for_prompt) || str(folder.content) || str(rawOutput.content) || matches.join('\n');
}
