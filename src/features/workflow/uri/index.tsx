import type { App, Feature } from '@/core/app';
import { normalizePath, sanitizeFileName } from '@/core/path';
import { copyText } from '@/ui/shell/leafMenu';
import { reportError } from '../shared/vaultUtils';
import { buildOpenUri, parseTesseraUri, type UriAction } from './parseUri';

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

/** Where a link came from: a note is untrusted content, so changes it asks for need a confirmation. */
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
        if ((origin === 'note' || op !== 'create') && !(await confirmWrite(app, op, op === 'create' ? path : existing!))) return;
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
      case 'daily':
        await (await import('../daily')).openDailyNote(app);
        return;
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

export const uriFeature: Feature = {
  id: 'uri',
  name: 'URI handling',
  description: 'Handles tessera:// and obsidian:// links that open, create or search notes, and copies links to notes.',
  defaultOn: true,
  setup(app) {
    const offs: (() => void)[] = [];
    let disposed = false;

    // Notes send tessera:// and obsidian:// links here instead of to the OS (see editor/live).
    const onNoteUri = (e: Event) => {
      const url = (e as CustomEvent<{ url?: unknown }>).detail?.url;
      if (typeof url === 'string') handleUri(app, url, 'note');
    };
    window.addEventListener('tessera:open-uri', onNoteUri);
    offs.push(() => window.removeEventListener('tessera:open-uri', onNoteUri));

    const native = window.tesseraNative;
    if (native?.onOpenUrl) {
      offs.push(native.onOpenUrl((req) => {
        if (req.vault && req.vault !== app.vault.name) return;
        if (req.file) void handleUriAction(app, { action: 'open', vault: req.vault || undefined, file: req.file });
      }));
    }
    if (app.platform.shell === 'capacitor') {
      void import('@capacitor/app')
        .then(async ({ App: CapApp }) => {
          const handle = await CapApp.addListener('appUrlOpen', (ev: { url: string }) => handleUri(app, ev.url));
          if (disposed) void handle.remove();
          else offs.push(() => void handle.remove());
        })
        .catch((err) => console.warn('uri: the Capacitor app plugin is unavailable', err));
    }

    offs.push(
      app.commands.register({
        id: 'uri:copy-link',
        name: 'URI: Copy link to this note',
        icon: 'link',
        check: (checking) => {
          const f = app.workspace.activeFile();
          if (!f) return false;
          if (!checking) void copyText(app, buildOpenUri(app.vault.name, f), 'Link copied');
          return true;
        },
      }),
    );
    return () => {
      disposed = true;
      offs.forEach((o) => o());
    };
  },
};
