import type { PatchChange } from '@/platform/agentNative';
import { unixLines } from './patchApply';
import { mcpToolName, type ApprovalFile, type ApprovalLine } from './types';

/** Characters of all files of one approval together. */
const LIMIT = 20_000;

const split = (text: string) => (text ? unixLines(text).replace(/\n$/, '').split('\n') : []);
const whole = (kind: ApprovalLine['kind'], text: string): ApprovalLine[] => split(text).map((l) => ({ kind, text: l }));
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const VERB = { add: 'Create', update: 'Edit', delete: 'Delete', move: 'Rename' } as const;

function cutter(limit: number) {
  let more = 0;
  return {
    cut(text: string, room = limit): string {
      more += Math.max(0, text.length - room);
      return text.slice(0, room);
    },
    rest: () => (more ? { more } : {}),
  };
}

/** Leaves out only the "@@" syntax. Any other line without a sign stays, because the policy judged it too. */
function diffLines(diff: string): ApprovalLine[] {
  const out: ApprovalLine[] = [];
  let hunks = false;
  for (const line of split(diff)) {
    const head = /^@@(?: -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@)?(.*)$/.exec(line);
    if (head) {
      hunks = true;
      const text = [head[1] === undefined ? '' : `Line ${head[1]}`, head[2].trim()].filter(Boolean).join(': ');
      if (text || out.length) out.push({ kind: 'note', text });
    } else if (!hunks && /^(?:---|\+\+\+) /.test(line)) out.push({ kind: 'note', text: line });
    else if (line.startsWith('+')) out.push({ kind: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) out.push({ kind: 'del', text: line.slice(1) });
    else if (hunks && (line.startsWith(' ') || !line)) out.push({ kind: 'context', text: line.slice(1) });
    else out.push({ kind: 'note', text: line.replace(/^\\ /, '') });
  }
  return out;
}

/** What an edit of one file removes and adds, or undefined for a tool that has no such form. The caller names the file. */
export function editFiles(name: string, input: Record<string, unknown>): ApprovalFile[] | undefined {
  const { cut, rest } = cutter(LIMIT);
  if (name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    const { old_string: old, new_string: fresh } = input;
    // Half each, so that a long old text cannot hide the new one.
    const lines = [...whole('del', cut(old, LIMIT / 2)), ...whole('add', cut(fresh, LIMIT / 2))];
    if (input.replace_all === true) lines.unshift({ kind: 'note', text: 'Every occurrence is replaced' });
    if (old && fresh && old.endsWith('\n') !== fresh.endsWith('\n')) lines.push({ kind: 'note', text: `${fresh.endsWith('\n') ? 'Adds' : 'Removes'} the line break at the end` });
    return [{ lines, ...rest() }];
  }
  if ((name === 'Write' || name === 'create_note' || name === mcpToolName('create_note')) && typeof input.content === 'string') {
    return [{ lines: input.content ? whole('add', cut(input.content)) : [{ kind: 'note', text: 'Empty file' }], ...rest() }];
  }
  return undefined;
}

export const patchVerb = ({ kind }: PatchChange, replaces = false): ApprovalFile['verb'] => (replaces ? 'Replace' : VERB[kind]);

/** `share` is the number of files in the call, which divide the limit so that one cannot push the others out. */
export function patchFile(change: PatchChange, share: number, label: string, replaces = false): ApprovalFile {
  const { cut, rest } = cutter(Math.ceil(LIMIT / share));
  const lines = [...(change.diff ? diffLines(cut(change.diff)) : []), ...whole('add', cut(str(change.content)))];
  return { verb: patchVerb(change, replaces), label, lines, ...rest() };
}

/** "Change 3 files, delete 1". A replaced file is gone as well, so it is counted too. */
export function patchTitle(verbs: readonly ApprovalFile['verb'][]): string {
  const count = (verb: ApprovalFile['verb']) => verbs.filter((v) => v === verb).length;
  const [deleted, replaced] = [count('Delete'), count('Replace')];
  return `Change ${verbs.length} files${deleted ? `, delete ${deleted}` : ''}${replaced ? `, replace ${replaced}` : ''}`;
}
