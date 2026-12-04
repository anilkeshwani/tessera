import type { App } from '@/core/app';
import type { CreateNoteOptions, FileManager } from '@/core/files';
import { normalizePath, stem } from '@/core/path';
import { matchDefaultTemplate } from './defaultRules';

export async function createNote(app: Pick<App, 'vault' | 'settings' | 'ui'>, files: FileManager, opts: CreateNoteOptions) {
  const { vault, settings } = app;
  const folder = normalizePath(opts.folder ?? files.newNoteFolder(opts.sourcePath));
  if (folder && !vault.exists(folder)) await vault.createFolder(folder);
  const name = (opts.name ?? 'Untitled').replace(/\.md$/i, '');
  const path = vault.availablePath(folder, name, 'md');
  const config = settings.store.templates;
  const match = opts.content === undefined && settings.store.features.templates !== false
    ? matchDefaultTemplate(config, path, opts.template) : null;
  let template = '';
  if (match) {
    try {
      template = await vault.read(match.template);
    } catch {
      app.ui.notice(`${match.label}: template "${match.template}" could not be read. The note has no template.`);
    }
  }
  let content = opts.content ?? '';
  let cursor: number | undefined;
  if (template || opts.properties && Object.keys(opts.properties).length) {
    const { prepareNewNote } = await import('./applyTemplate');
    const result = prepareNewNote(template, {
      title: stem(path), now: new Date(), dateFormat: config.dateFormat, timeFormat: config.timeFormat,
    }, opts.properties, opts.content);
    content = result.content;
    cursor = result.cursor;
  }
  const entry = await vault.create(path, content);
  if (cursor !== undefined) entry.initialCursor = cursor;
  return entry;
}
