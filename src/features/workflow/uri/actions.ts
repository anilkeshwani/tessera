import type { App } from '@/core/app';
import { normalizePath, sanitizeFileName } from '@/core/path';
import { reportError } from '../shared/vaultUtils';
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

/** Asks before a link creates, appends to or overwrites a note. Returns false when declined. */
async function confirmWrite(app: App, op: 'create' | 'append' | 'overwrite', path: string): Promise<boolean> {
  const verb = op === 'create' ? 'Create' : op === 'append' ? 'Append to' : 'Overwrite';
  return app.ui.confirm({
    title: `${verb} "${path}"?`,
    message: `A link asks to ${verb.toLowerCase()} the note "${path}".`,
    confirmLabel: verb,
    danger: op === 'overwrite',
  });
}

export async function handleUriAction(app: App, action: UriAction, origin: UriOrigin = 'os'): Promise<void> {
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
        const name = sanitizeFileName(action.name.replace(/\.md$/i, '')) || 'Untitled';
        const folder = action.folder ? normalizePath(action.folder) : '';
        const path = folder ? `${folder}/${name}.md` : `${name}.md`;
        const existing = app.vault.get(path) && !app.vault.get(path)!.isFolder ? path : null;
        const op = existing && action.append ? 'append' : existing && action.overwrite ? 'overwrite' : 'create';
        if (!(await confirmWrite(app, op, op === 'create' ? path : existing!))) return;
        let target: string;
        if (op === 'append') {
          await app.files.append(existing!, action.content);
          target = existing!;
        } else if (op === 'overwrite') {
          await app.vault.modify(existing!, action.content);
          target = existing!;
        } else {
          target = (await app.files.createNote({ name, content: action.content, ...(folder ? { folder } : {}) })).path;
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
        const path = periods.notePathFor(app, 'day', periods.currentStart(app, 'day'));
        if (!app.vault.exists(path) && !(await confirmWrite(app, 'create', path))) return;
        await (await import('../daily')).openDailyNote(app);
        return;
      }
    }
  } catch (err) {
    reportError(app, 'Could not follow the link', err);
  }
}

/** Handles a raw `tessera://` or `obsidian://` URL. Unknown or malformed links are reported and ignored. */
export function handleUri(app: App, url: string, origin: UriOrigin = 'os'): void {
  const action = parseTesseraUri(url);
  if (!action) {
    app.ui.notice('This link is not supported.', { kind: 'error' });
    return;
  }
  void handleUriAction(app, action, origin);
}
