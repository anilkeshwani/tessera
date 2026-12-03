import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { esc, lineAttr, type RenderEnv } from '../env';

const TASK_RE = /^\[([^\]\n])\](?:[ \t]+|$)/;

/** Turns list items starting with `[c]` into tasks. Runs before inline parsing. */
function tasks(state: StateCore): void {
  const env = state.env as RenderEnv;
  const src = state.tokens;
  const out: Token[] = [];
  const lists: Token[] = [];
  let changed = false;
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') lists.push(t);
    else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') lists.pop();
    if (t.type === 'inline' && i >= 2 && src[i - 1].type === 'paragraph_open' && src[i - 2].type === 'list_item_open') {
      const m = TASK_RE.exec(t.content);
      if (m) {
        const status = m[1];
        const li = src[i - 2];
        t.content = t.content.slice(m[0].length);
        li.attrJoin('class', status === ' ' ? 'task-list-item' : 'task-list-item is-checked');
        li.attrSet('data-task', status);
        li.attrSet('data-line', lineAttr(env, li.map?.[0] ?? 0));
        const list = lists[lists.length - 1];
        if (list && !(list.attrGet('class') ?? '').includes('contains-task-list')) list.attrJoin('class', 'contains-task-list');
        const cb = new state.Token('task_checkbox', 'input', 0);
        cb.level = t.level;
        cb.meta = { status };
        out.push(cb);
        changed = true;
      }
    }
    out.push(t);
  }
  if (!changed) return;
  src.length = 0;
  for (const t of out) src.push(t);
}

/** Sets the status character of the task on zero-based `line`. Returns `text` unchanged when the line is not a task. */
export function setTaskStatus(text: string, line: number, status: string): string {
  let start = 0;
  for (let l = 0; l < line; l++) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) return text;
    start = nl + 1;
  }
  let end = text.indexOf('\n', start);
  if (end < 0) end = text.length;
  const lineText = text.slice(start, end);
  const m = /^([ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)[^\]\n](\])/.exec(lineText);
  if (!m) return text;
  return text.slice(0, start) + m[1] + status + lineText.slice(m[1].length + 1) + text.slice(end);
}

/** Task list items `- [ ]`, `- [x]` and any other status character. */
export function tasksPlugin(md: MarkdownIt): void {
  md.core.ruler.before('inline', 'tasks', tasks);
  md.renderer.rules.task_checkbox = (tokens, idx, _o, env: RenderEnv) => {
    const status = tokens[idx].meta.status as string;
    return `<input type="checkbox" class="task-list-item-checkbox" data-task="${esc(status)}"${status !== ' ' ? ' checked' : ''}${env?.static ? ' disabled' : ''}>`;
  };
}
