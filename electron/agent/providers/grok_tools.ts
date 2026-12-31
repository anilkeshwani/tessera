import { type AcpCall, byKind, type DescribedTool, hasOnlyTexts, type NamedTool } from './acp_tools';
import { isObject, type Json, list, str } from './json';

const MCP_SEPARATOR = '__';
/** All fields of a search for file names. */
const GLOB_FIELDS = new Set(['variant', 'target_directory', 'path', 'glob_pattern', 'pattern']);

/** A folder and what to list in it, which Grok can give as one text such as "daily/*.md". A plain folder has no pattern. */
function splitTarget(target: string): Json {
  const parts = target.split('/');
  const at = parts.findIndex((p) => /[*?[{\\]/.test(p));
  if (at < 0) return { path: target };
  const folder = parts.slice(0, at).join('/') || (at > 0 ? '/' : '');
  return { pattern: parts.slice(at).join('/'), ...(folder ? { path: folder } : {}) };
}

/**
 * A search for file names. The pattern and the folder have other names in some of Grok's toolsets. Null when
 * the mapped call would hide a part of the input, because Grok could go by that part.
 */
function globSearch(raw: Json): NamedTool | null {
  const differ = (a: unknown, b: unknown) => str(a) !== '' && str(b) !== '' && a !== b;
  if (!hasOnlyTexts(raw, GLOB_FIELDS) || differ(raw.target_directory, raw.path) || differ(raw.glob_pattern, raw.pattern)) return null;
  const path = str(raw.target_directory) || str(raw.path);
  const pattern = str(raw.glob_pattern) || str(raw.pattern);
  if (!pattern) return path ? { name: 'Glob', input: splitTarget(path) } : null;
  return { name: 'Glob', input: { pattern, ...(path ? { path } : {}) } };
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

/** Text of a result that Grok reports only in `rawOutput`, in a shape of each tool's own. */
export function grokRawResult(rawOutput: unknown): string {
  if (!isObject(rawOutput)) return '';
  const edits = isObject(rawOutput.EditsApplied) ? rawOutput.EditsApplied : {};
  const folder = isObject(rawOutput.Content) ? rawOutput.Content : {};
  const matches = list(rawOutput.file_matches).flatMap((f) => list(f.matches).map((m) => `${str(f.path)}:${String(m.line_number)}:${str(m.content)}`));
  return str(edits.tool_output_for_prompt) || str(rawOutput.output_for_prompt) || str(folder.content) || str(rawOutput.content) || matches.join('\n');
}
