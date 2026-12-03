import { EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { ctxOf } from '../live/context';
import { htmlToMarkdown } from '../logic/htmlToMarkdown';

const URL_RE = /^(https?:\/\/|mailto:|obsidian:\/\/|tessera:\/\/)\S+$/i;

/** Saves files as attachments and returns the embed text for each. */
export async function saveFilesAsEmbeds(view: EditorView, files: File[]): Promise<string> {
  const ctx = ctxOf(view.state);
  const app = ctx.app;
  if (!app) return '';
  const out: string[] = [];
  for (const f of files) {
    const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${timestamp()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    try {
      const entry = await app.files.saveAttachment(name, new Uint8Array(await f.arrayBuffer()), ctx.path());
      out.push('!' + app.metadata.generateLink(entry.path, ctx.path()));
    } catch (err) {
      app.ui.notice(`Could not save "${name}": ${err instanceof Error ? err.message : String(err)}`, { kind: 'error' });
    }
  }
  return out.join('\n');
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Decides what a paste inserts. Exported for tests; null means "let CodeMirror paste as usual". */
export function pasteText(opts: { plain: string; html: string | null; selection: string; plainOnly: boolean }, convert = htmlToMarkdown): string | null {
  const plain = opts.plain;
  if (opts.selection && URL_RE.test(plain.trim()) && !/\n/.test(opts.selection) && !URL_RE.test(opts.selection.trim())) {
    return `[${opts.selection}](${plain.trim()})`;
  }
  if (opts.plainOnly || !opts.html) return null;
  // Code editors put syntax-colored HTML on the clipboard; their plain text is what people want.
  if (/<meta[^>]+vscode|data-ccp-|class="?(cm-|monaco)|<pre[^>]*>[\s\S]*<\/pre>\s*$/i.test(opts.html) && /\n/.test(plain)) return null;
  const md = convert(opts.html);
  return md.trim() ? md : null;
}

/** Editors whose next paste, within half a second, keeps the clipboard's plain text. */
const plainNext = new WeakSet<EditorView>();

/**
 * Marks the next paste into `view` as plain text. The `editor:paste-plain` command calls this on
 * its key and leaves the keystroke alone, so the native paste that follows carries the text.
 */
export function armPlainPaste(view: EditorView): boolean {
  plainNext.add(view);
  setTimeout(() => plainNext.delete(view), 500);
  return true;
}

export function pasteHandling(): Extension {
  return [
    EditorView.domEventHandlers({
      paste(e, view) {
        const data = e.clipboardData;
        if (!data) return false;
        const files = [...data.files];
        if (files.length && !data.getData('text/plain')) {
          e.preventDefault();
          void saveFilesAsEmbeds(view, files).then((text) => text && view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true }));
          return true;
        }
        const sel = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
        const text = pasteText({ plain: data.getData('text/plain'), html: data.getData('text/html') || null, selection: sel, plainOnly: plainNext.has(view) });
        plainNext.delete(view);
        if (text === null) return false;
        e.preventDefault();
        view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
        return true;
      },
      drop(e, view) {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!files.length) return false;
        e.preventDefault();
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
        void saveFilesAsEmbeds(view, files).then((text) => {
          if (!text) return;
          const line = view.state.doc.lineAt(pos);
          const insert = (pos > line.from ? '\n' : '') + text + '\n';
          view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length }, userEvent: 'input.drop', scrollIntoView: true });
        });
        return true;
      },
    }),
  ];
}
