import type { App } from '@/core/app';
import { parseFrontmatter, splitFrontmatter, stringifyFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { basename, isMarkdown, normalizePath } from '@/core/path';
import { defangAgentText, defangUserText, joinNoteParts, literalAgentText, type NotePart } from '../agentMarkdown';
import { patchChanges } from '../policy';
import { MCP_SERVER, type SessionSnapshot, type TranscriptItem } from '../types';

export const CONVERSATION_KEY = 'agent-conversation';
/** "<last written item id> <hash of the body>", to tell the user's edits apart and append after them. */
const SAVED_KEY = 'agent-saved';
const LINK_LIMIT = 100;
const NAME_LIMIT = 60;

type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;
type Excluded = (path: string) => boolean;

interface Context {
  app: App;
  notePath: string;
  isExcluded: Excluded;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (s: string, limit: number) => s.replace(/\s+/g, ' ').trim().slice(0, limit);
const pad = (n: number) => String(n).padStart(2, '0');

function hash(text: string): string {
  let h = 0x811c9dc5;
  const s = text.replace(/\r\n/g, '\n').trim();
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

function isFile(app: App, path: string): boolean {
  const entry = app.vault.get(path);
  return !!entry && !entry.isFolder;
}

function link({ app, notePath }: Context, path: string): string {
  const made = app.metadata.generateLink(path, notePath);
  return made.startsWith('[[') ? made : `[[${path.replace(/\.md$/i, '')}]]`;
}

/** Keeps a code fence the text leaves open from swallowing the rest of the note. `escape` also defuses headings. */
function contain(text: string, escape = false): string {
  let open = '';
  const lines = text.split('\n').map((line) => {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (fence && fence[1].startsWith(open) && !fence[2].trim()) open = '';
      return line;
    }
    if (fence) open = fence[1];
    return escape ? line.replace(/^( {0,3})(#{1,6})(?=\s|$)/, '$1\\$2') : line;
  });
  return lines.join('\n') + (open ? `\n${open}` : '');
}

function toolLine(ctx: Context, item: ToolItem): string {
  const short = item.name.replace(`mcp__${MCP_SERVER}__`, '');
  const { input } = item;
  const root = ctx.app.fs.absolutePath?.('')?.replace(/[\\/]+$/, '');
  const file = (value: unknown): string => {
    let path = str(value);
    if (!path) return 'a file';
    if (root && path.startsWith(`${root}/`)) path = path.slice(root.length + 1);
    return ctx.isExcluded(normalizePath(path)) ? 'an excluded file' : basename(path);
  };
  const path = input.file_path ?? input.notebook_path ?? input.path;
  const query = oneLine(str(input.query) || str(input.pattern), 100);
  let text: string;
  if (short === 'Bash') text = 'Ran a command';
  else if (short === 'Read' || short === 'read_note') text = `Read ${file(path)}`;
  else if (/^(Edit|MultiEdit|NotebookEdit|update_frontmatter)$/.test(short)) text = `Edited ${file(path)}`;
  else if (short === 'Write' || short === 'create_note') text = `Wrote ${file(path)}`;
  else if (short === 'Delete') text = `Deleted ${file(path)}`;
  else if (short === 'Patch') text = `Edited ${(patchChanges(input) ?? []).map((c) => file(c.path)).join(', ') || 'files'}`;
  else if (short === 'rename_note') text = `Renamed ${file(input.from)} to ${file(input.to)}`;
  else if (query) text = `Search: ${query}`;
  else text = `Used ${short.replace(/_/g, ' ')}`;
  const failed = item.status === 'denied' ? ' (denied)' : item.status === 'error' ? ' (failed)' : '';
  return `- ${defangAgentText(oneLine(text, 200))}${failed}`;
}

function renderItems(ctx: Context, items: readonly TranscriptItem[]): NotePart[] {
  const blocks: NotePart[] = [];
  const agent = (text: string, raw: string) => blocks.push({ text, literal: literalAgentText(raw) });
  let tools: string[] = [];
  const flush = () => {
    if (tools.length) agent(tools.join('\n'), tools.join('\n'));
    tools = [];
  };
  for (const item of items) {
    if (item.kind === 'tool') {
      tools.push(toolLine(ctx, item));
      continue;
    }
    if (item.kind === 'notice' && item.level !== 'error') continue;
    flush();
    if (item.kind === 'user') {
      const you = (text: string) => `## You\n\n${contain(text, true)}`;
      blocks.push({ text: you(defangUserText(item.text.trim())), literal: you(literalAgentText(item.text.trim())), user: true });
    }
    else if (item.kind === 'assistant') agent(`## Agent\n\n${contain(defangAgentText(item.text.trim()))}`, `## Agent\n\n${item.text.trim()}`);
    else if (item.kind === 'notice') {
      const text = oneLine(item.text, 500);
      agent(`*${defangAgentText(text).replace(/\*/g, '\\*')}*`, `*${text}*`);
    } else {
      const changed = item.files.filter((f) => !ctx.isExcluded(f.path)).map((f) => (isFile(ctx.app, f.path) ? link(ctx, f.path) : basename(f.path)));
      if (changed.length) agent(`Changed: ${changed.join(', ')}`, `Changed: ${changed.join(', ')}`);
    }
  }
  flush();
  return blocks;
}

function renderBody(ctx: Context, snapshot: SessionSnapshot): string {
  const title = oneLine(snapshot.title, 200);
  const heading = { text: `# ${defangAgentText(title) || 'Conversation'}`, literal: `# ${literalAgentText(title) || 'Conversation'}` };
  return `${joinNoteParts([heading, ...renderItems(ctx, snapshot.items)])}\n`;
}

/** `previous` holds the links already in the note, which keeps the ones a rename rewrote. */
function links(ctx: Context, paths: string[], previous: unknown): string[] {
  const kept = (Array.isArray(previous) ? previous : []).map((v) => {
    const target = /^\[\[([^\]|#]+)/.exec(str(v))?.[1];
    return target ? (ctx.app.metadata.resolve(target, ctx.notePath) ?? '') : '';
  });
  const wanted = [...new Set([...paths, ...kept])].filter((p) => p && p !== ctx.notePath && isFile(ctx.app, p) && !ctx.isExcluded(p));
  return [...new Set(wanted.map((p) => link(ctx, p)))].sort().slice(0, LINK_LIMIT);
}

function properties(ctx: Context, snapshot: SessionSnapshot, previous: Record<string, unknown>): Record<string, unknown> {
  const changed = [...snapshot.changed, ...snapshot.items.flatMap((i) => (i.kind === 'changes' ? i.files.map((f) => f.path) : []))];
  const read = links(ctx, snapshot.reads.map((r) => r.path), previous['notes-read']);
  const written = links(ctx, changed, previous['notes-changed']);
  return {
    [CONVERSATION_KEY]: snapshot.id,
    created: new Date(snapshot.createdAt).toISOString(),
    updated: new Date(snapshot.updatedAt).toISOString(),
    provider: snapshot.provider,
    model: snapshot.model || undefined,
    'notes-read': read.length ? read : undefined,
    'notes-changed': written.length ? written : undefined,
  };
}

const defined = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));

export function renderTranscriptNote(snapshot: SessionSnapshot, app: App, isExcluded: Excluded = () => false, notePath = ''): string {
  const ctx = { app, notePath, isExcluded };
  const body = renderBody(ctx, snapshot);
  const data = { ...properties(ctx, snapshot, {}), [SAVED_KEY]: `${snapshot.items.at(-1)?.id ?? ''} ${hash(body)}` };
  return stringifyFrontmatter(defined(data)) + body;
}

function noteName(snapshot: SessionSnapshot): string {
  const d = new Date(snapshot.createdAt);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
  const title = snapshot.title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_LIMIT).replace(/[. ]+$/, '');
  return `${stamp} ${title || 'Conversation'}`;
}

async function carries(app: App, path: string, id: string): Promise<boolean> {
  return isMarkdown(path) && isFile(app, path) && parseFrontmatter(await app.vault.read(path))?.[CONVERSATION_KEY] === id;
}

/** The note of a conversation: at `hint`, or wherever the index knows its id after a move or rename. */
export async function findConversationNote(app: App, id: string, hint: string | undefined): Promise<string | null> {
  if (hint && (await carries(app, hint, id))) return hint;
  for (const path of app.metadata.indexedNotes?.() ?? []) {
    if (app.metadata.getCache(path)?.frontmatter?.[CONVERSATION_KEY] === id && (await carries(app, path, id))) return path;
  }
  return null;
}

/** Writes the conversation's note and returns its path, or null when the agent is kept out of it. */
export async function saveTranscriptNote(
  app: App,
  snapshot: SessionSnapshot,
  folder: string,
  existingPath: string | undefined,
  isExcluded: Excluded,
): Promise<string | null> {
  if (isExcluded(folder)) return null;
  const found = await findConversationNote(app, snapshot.id, existingPath);
  if (!found) {
    if (folder && !app.vault.exists(folder)) await app.vault.createFolder(folder);
    const path = app.vault.availablePath(folder, noteName(snapshot), 'md');
    if (isExcluded(path)) return null;
    await app.vault.create(path, renderTranscriptNote(snapshot, app, isExcluded, path));
    return path;
  }
  if (isExcluded(found)) return null;

  const ctx = { app, notePath: found, isExcluded };
  const text = await app.vault.read(found);
  const { bodyStart } = splitFrontmatter(text);
  const previous = parseFrontmatter(text) ?? {};
  const [lastId, lastHash] = str(previous[SAVED_KEY]).split(' ');
  let body = text.slice(bodyStart);
  let saved = lastHash;
  if (hash(body) === lastHash) {
    body = renderBody(ctx, snapshot);
    saved = hash(body);
  } else {
    // The user edited the note: only turns it does not have yet go in, below their text.
    const added = renderItems(ctx, snapshot.items.slice(snapshot.items.findIndex((i) => i.id === lastId) + 1));
    const before = `${body.trimEnd()}\n\n`;
    if (added.length) body = `${before}${joinNoteParts(added, before)}\n`;
  }
  const head = updateFrontmatter(text.slice(0, bodyStart), (fm) => {
    Object.assign(fm, properties(ctx, snapshot, previous), { [SAVED_KEY]: `${snapshot.items.at(-1)?.id ?? ''} ${saved ?? ''}` });
  });
  if (head + body !== text) await app.vault.modify(found, head + body);
  return found;
}
