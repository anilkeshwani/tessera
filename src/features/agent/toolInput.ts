import { editFiles, patchFile } from './approvalFiles';
import { patchChanges, toVaultPath } from './policy';
import { MCP_SERVER, type ApprovalFile } from './types';

type Input = Record<string, unknown>;

const OWN = `mcp__${MCP_SERVER}__`;
const KNOWN = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Delete', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch']);
const PATHS = new Set(['file_path', 'notebook_path', 'path', 'cwd', 'from', 'to']);
/** Shown first and without their name, because the value speaks for itself. */
const PRIMARY = ['file_path', 'notebook_path', 'path', 'command', 'url', 'query', 'pattern'];

/** What a call was given, as text for the tools Tessera knows and as JSON for any other. "" for a call without input. */
export function inputText(name: string, input: Input, root: string): string {
  if (!KNOWN.has(name) && !name.startsWith(OWN)) return JSON.stringify(input, null, 2);
  const entries = Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const show = (key: string, v: unknown) => (typeof v !== 'string' ? JSON.stringify(v) : PATHS.has(key) && root ? toVaultPath(v, root) || v : v);
  const first = PRIMARY.find((k) => entries.some(([key]) => key === k));
  const rest = entries.filter(([key]) => key !== first).map(([key, v]) => `${key.replace(/_/g, ' ')}: ${show(key, v)}`);
  return [...(first ? [show(first, input[first])] : []), ...rest].join('\n');
}

/** The change a call asked for, drawn as a diff, or undefined for a call that is no such write. */
export function inputFiles(name: string, input: Input, root: string): ApprovalFile[] | undefined {
  const short = (path: string) => (root && toVaultPath(path, root)) || path;
  const path = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : '';
  if (name !== 'Patch') return editFiles(name, input)?.map((f) => ({ ...f, label: short(path) }));
  const changes = patchChanges(input);
  return changes?.map((c) => patchFile(c, changes.length, c.moveTo ? `${short(c.path)} to ${short(c.moveTo)}` : short(c.path)));
}
