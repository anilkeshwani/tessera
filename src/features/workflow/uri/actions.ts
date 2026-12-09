import type { App } from '@/core/app';
import { splitFrontmatter } from '@/core/frontmatterSplit';
import { normalizePath, sanitizeFileName } from '@/core/path';
import type { OpenUrlRequest, TesseraNative } from '@/platform/tesseraNative';
import { createNoteAt, reportError } from '../shared/vaultUtils';
import { parseTesseraUri, type UriAction } from './parseUri';

export type { UriAction };

/** Finds the note a `file` (link text) or `path` parameter names. */
function resolveTarget(app: App, action: Extract<UriAction, { action: 'open' }>): string | null {
  const candidates = [action.path, action.file].filter((x): x is string => !!x).map((x) => normalizePath(x));
  for (const c of candidates) {
    for (const p of [c, `${c}.md`]) if (app.vault.get(p) && !app.vault.get(p)!.isFolder) return p;
  }
  for (const c of candidates) {
    const hit = app.metadata.resolve(c.replace(/\.md$/i, ''), '');
    if (hit) return hit;
  }
  return null;
}

/** Where a link came from. Neither origin is trusted: on mobile, any web page can send an OS link. */
export type UriOrigin = 'note' | 'os';

type WriteOp = 'create' | 'append' | 'prepend' | 'overwrite';
const VERB: Record<WriteOp, string> = { create: 'Create', append: 'Append to', prepend: 'Prepend to', overwrite: 'Overwrite' };

/** What the main process adds to a link from another app. */
export interface UriContext {
  /** Clipboard text read when the link arrived, for a link with the `clipboard` parameter. */
  clipboard?: string;
}

/** The text a link writes: the clipboard's for a link from another app that asks for it, otherwise `content`. */
function textOf(write: { content?: string; clipboard?: boolean }, origin: UriOrigin, ctx: UriContext): { text: string; fromClipboard: boolean } {
  const fromClipboard = !!write.clipboard && origin === 'os' && !!ctx.clipboard;
  return { text: fromClipboard ? ctx.clipboard! : write.content ?? '', fromClipboard };
}

/** Links from other apps that are waiting for an answer. One at a time, so a burst of links cannot stack questions. */
let asking = false;

/**
 * Asks before a link creates, appends to, prepends to or overwrites a note. Returns false when declined.
 * A link from another app was not started here, so its question names the vault, leaves the focus on
 * Cancel and is refused while another one is open.
 */
async function confirmWrite(app: App, op: WriteOp, path: string, origin: UriOrigin, written?: { text: string; fromClipboard: boolean }): Promise<boolean> {
  const verb = VERB[op];
  const n = written?.text.length ?? 0;
  const size = n ? ` with ${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'}${written!.fromClipboard ? ' from the clipboard' : ''}` : '';
  const ask = (fromOs: boolean) =>
    app.ui.confirm({
      title: `${verb} "${path}"?`,
      message: `A link asks to ${verb.toLowerCase()} the note "${path}"${fromOs ? ` in the vault "${app.vault.name}"` : ''}${size}.`,
      confirmLabel: verb,
      danger: op === 'overwrite',
      ...(fromOs ? { cancelFocused: true } : {}),
    });
  if (origin !== 'os') return ask(false);
  if (asking) {
    app.ui.notice('Another link is waiting for your answer. This one was not followed.', { kind: 'error' });
    return false;
  }
  asking = true;
  try {
    return await ask(true);
  } finally {
    asking = false;
  }
}

/** Append wins over prepend, and prepend over overwrite, so a link with several flags does the least damage. */
const flagOp = (w: { append?: boolean; prepend?: boolean; overwrite?: boolean }): Exclude<WriteOp, 'create'> | null =>
  w.append ? 'append' : w.prepend ? 'prepend' : w.overwrite ? 'overwrite' : null;

/** Changes an existing note. Prepended text goes below the properties, so they stay at the top of the file. */
async function writeExisting(app: App, op: Exclude<WriteOp, 'create'>, path: string, text: string): Promise<void> {
  if (op === 'append') return app.files.append(path, text);
  if (op === 'overwrite') return void (await app.vault.modify(path, text));
  await app.vault.process(path, (old) => {
    const split = splitFrontmatter(old);
    // Without properties the text goes after a byte order mark, which has to stay first.
    const at = split.yaml === null && old.charCodeAt(0) === 0xfeff ? 1 : split.bodyStart;
    const eol = old.includes('\r\n') ? '\r\n' : '\n';
    const head = old.slice(0, at);
    const block = eol === '\n' ? text : text.replace(/\r?\n/g, eol);
    const tail = old.slice(at);
    // Properties that end the file have no line break after their closing fence.
    const gap = split.yaml !== null && !/\n$/.test(head) ? eol : '';
    return head + gap + (/\n$/.test(block) || !tail ? block : block + eol) + tail;
  });
}

export async function handleUriAction(app: App, action: UriAction, origin: UriOrigin = 'os', ctx: UriContext = {}): Promise<void> {
  if (action.vault && action.vault !== app.vault.name) {
    app.ui.notice(`This link is for the vault "${action.vault}". The open vault is "${app.vault.name}".`, { kind: 'error' });
    return;
  }
  try {
    switch (action.action) {
      case 'open': {
        const hash = (action.file ?? '').indexOf('#');
        const target = resolveTarget(app, hash < 0 ? action : { ...action, file: action.file!.slice(0, hash) });
        if (!target) {
          app.ui.notice(`The note "${action.path ?? action.file}" was not found.`, { kind: 'error' });
          return;
        }
        await app.workspace.openFile(target, hash < 0 ? undefined : { state: { subpath: action.file!.slice(hash) } });
        return;
      }
      case 'new': {
        const written = textOf(action, origin, ctx);
        if (!action.name && !written.text) {
          app.ui.notice('The link has no note name and no text.', { kind: 'error' });
          return;
        }
        const name = sanitizeFileName(action.name.replace(/\.md$/i, '')) || 'Untitled';
        // Checked after cleaning: a name such as ":.git" turns into a hidden file only then.
        if (name.startsWith('.')) {
          app.ui.notice('This link is not supported.', { kind: 'error' });
          return;
        }
        const folder = action.folder ? normalizePath(action.folder) : '';
        const path = folder ? `${folder}/${name}.md` : `${name}.md`;
        const existing = app.vault.get(path) && !app.vault.get(path)!.isFolder ? path : null;
        const op: WriteOp = (existing && flagOp(action)) || 'create';
        if (!(await confirmWrite(app, op, op === 'create' ? path : existing!, origin, written))) return;
        let target: string;
        if (op === 'create') target = (await app.files.createNote({ name, content: written.text, ...(folder ? { folder } : {}) })).path;
        else {
          await writeExisting(app, op, existing!, written.text);
          target = existing!;
        }
        if (!action.silent || origin === 'note') await app.workspace.openFile(target);
        return;
      }
      case 'search':
        // The search pane listens for this event (see features/panes/search).
        window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: action.query } }));
        app.workspace.revealPane('search');
        return;
      case 'daily': {
        const periods = await import('../periodic/periodNotes');
        if (!periods.ensureEnabled(app, 'day')) return;
        const start = periods.currentStart(app, 'day');
        // The note of today can sit at an older path; a link must add to it, not make a second one.
        const path = periods.periodNotePathNow(app, 'day', start);
        const exists = app.vault.exists(path);
        const written = textOf(action, origin, ctx);
        if (!written.text) {
          if (!exists && !(await confirmWrite(app, 'create', path, origin))) return;
          await (await import('../daily')).openDailyNote(app);
          return;
        }
        // Without a flag the text is appended: a link never replaces today's note unless it says only overwrite.
        const how = flagOp(action) ?? 'append';
        if (!(await confirmWrite(app, exists ? how : 'create', path, origin, written))) return;
        if (!exists) await createNoteAt(app, path, await periods.periodNoteContent(app, 'day', start, path));
        await writeExisting(app, exists || how === 'prepend' ? how : 'append', path, written.text);
        if (!action.silent || origin === 'note') await app.workspace.openFile(path);
        return;
      }
    }
  } catch (err) {
    reportError(app, 'Could not follow the link', err);
  }
}

/** Handles a raw `tessera://` or `obsidian://` URL. Unknown or malformed links are reported and ignored. */
export function handleUri(app: App, url: string, origin: UriOrigin = 'os', ctx: UriContext & { vault?: string } = {}): void {
  const action = parseTesseraUri(url);
  if (!action) {
    app.ui.notice('This link is not supported.', { kind: 'error' });
    return;
  }
  // The main process already matched the link to this vault, by id or by name.
  void handleUriAction(app, ctx.vault ? { ...action, vault: ctx.vault } : action, origin, ctx);
}

/**
 * Follows links the main process hands to this window, starting with those that arrived while the
 * vault was loading. The returned function stops it, so links sent during a vault switch wait for the
 * next vault's listener.
 */
export function listenForOsLinks(app: App, native: TesseraNative): () => void {
  let stopped = false;
  const follow = (req: OpenUrlRequest) => {
    if (stopped || (req.vault && req.vault !== app.vault.name)) return;
    if (req.url) handleUri(app, req.url, 'os', { vault: req.vault || undefined, clipboard: req.clipboard });
    else if (req.file) void handleUriAction(app, { action: 'open', vault: req.vault || undefined, file: req.file });
  };
  const off = native.onOpenUrl(follow);
  void native.pendingUrls?.().then((reqs) => reqs.forEach(follow)).catch((err) => console.warn('uri: could not read the waiting links', err));
  return () => {
    stopped = true;
    off();
    void native.stopUrls?.().catch(() => {});
  };
}
