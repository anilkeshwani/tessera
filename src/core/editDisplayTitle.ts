import type { App } from './app';
import { updateFrontmatter } from './frontmatter';
import { parseMarkdown } from './metadata/parse';
import { openDocs } from '@/editor/doc/openDocs';
import { minimalChange } from '@/editor/doc/registry';

export function replaceTitleHeading(text: string, title: string): string {
  const h = parseMarkdown(text).headings.find((heading) => heading.level === 1);
  if (!h) throw new Error('The first H1 no longer exists');
  const raw = text.slice(h.pos.start, h.pos.end);
  const escaped = title.replace(/([\\`*_{}\[\]<>#!|&.+()~-])/g, '\\$1');
  const atx = /^(\s{0,3}#)[ \t]+/.exec(raw);
  if (atx) {
    const end = text.indexOf('\n', h.pos.start);
    const lineEnd = end < 0 ? text.length : end;
    const line = text.slice(h.pos.start, lineEnd);
    const closing = /([ \t]+#+[ \t]*)(\r?)$/.exec(line);
    const next = `${atx[0]}${escaped}${closing ? closing[1] : ''}${line.endsWith('\r') ? '\r' : ''}`;
    return text.slice(0, h.pos.start) + next + text.slice(lineEnd);
  }
  const underline = /(?:\r?\n)[ \t]*=+[ \t]*(?:\r?\n)?$/.exec(raw);
  if (!underline) throw new Error('The first H1 has an unsupported format');
  return text.slice(0, h.pos.start) + escaped + underline[0] + text.slice(h.pos.end);
}

export async function editDisplayTitle(app: App, path: string): Promise<void> {
  const titles = app.titles?.get();
  const record = titles?.record(path);
  if (!titles || !record) return;
  const value = await app.ui.prompt({ title: 'Edit title', value: record.text, confirmLabel: 'Save' });
  if (value === null) return;
  const title = value.trim().replace(/[\r\n]+/g, ' ');
  if (!title || title === record.text) return;
  try {
    if (!app.vault.exists(path)) throw new Error('The file was moved or deleted');
    const docs = openDocs(app);
    if (!docs) throw new Error('The Markdown editor is not available');
    const model = docs.acquire(path);
    try {
      await model.loaded;
      if (model.loadError) throw model.loadError;
      if (model.disposed) throw new Error('The file was moved or deleted');
      const text = model.text();
      const next = record.source === 'property'
        ? updateFrontmatter(text, (fm) => { fm[titles.property] = title; })
        : replaceTitleHeading(text, title);
      const before = model.doc.toString();
      const change = minimalChange(before, next.replace(/\r\n/g, '\n'));
      if (change) {
        const editor = app.workspace.leavesForFile(model.path).find((leaf) => leaf.editor)?.editor;
        if (editor) editor.cm.dispatch({ changes: change, userEvent: 'input.title' });
        else model.replace(change.from, change.to, change.insert);
      }
      await model.flush();
    } finally {
      docs.release(model);
    }
  } catch (error) {
    app.ui.notice(`Could not edit title: ${(error as Error).message}`, { kind: 'error' });
  }
}
