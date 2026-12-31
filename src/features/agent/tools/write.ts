import type { App } from '@/core/app';
import { metadataIdle } from '@/core/metadata';
import { dirname, extname, isMarkdown, normalizePath } from '@/core/path';
import type { ToolContext, VaultTool } from '../types';
import { assertVisible, canonicalPath, defineTool, isObject, objectSchema, reqString, stringProp, ToolError, type Input } from './shared';

const KNOWN_EXT = /\.(md|markdown|canvas|base|txt|drawio|excalidraw|png|jpe?g|gif|bmp|svg|webp|avif|pdf|mp3|wav|m4a|ogg|flac|webm|mp4|mov|mkv|ogv)$/i;
const CREATABLE = new Set(['md', 'markdown', 'canvas', 'base']);

const withExt = (path: string, ext: string) => (!path || !ext || KNOWN_EXT.test(path) ? path : `${path}.${ext}`);
const pathInput = (input: Input, key: string) => normalizePath(reqString(input, key).trim());

/** The path a new file would get, in the stored casing of the folders that already exist. */
function newPath(app: App, ctx: ToolContext, path: string): string {
  if (!path || path.split('/').some((s) => s.startsWith('.'))) throw new ToolError(`"${path}" is not a usable file path.`);
  const real = canonicalPath(app, path);
  const name = path.slice(path.lastIndexOf('/') + 1);
  const folder = dirname(real);
  const out = folder ? `${folder}/${name}` : name;
  assertVisible(ctx, out, path);
  assertVisible(ctx, real, path);
  return out;
}

async function assertFree(app: App, path: string): Promise<void> {
  if (app.vault.findCaseInsensitive(path) || (await app.vault.fs.stat(path))) throw new ToolError(`"${path}" already exists.`);
}

function targetsOf(fn: () => string[]): string[] {
  try {
    return fn();
  } catch {
    return [];
  }
}

/** The file a rename means, for the prompt and the tool alike: an exact name wins over the same name with ".md". */
function renameSource(app: App, input: Input): string {
  const asked = pathInput(input, 'from');
  const exact = app.vault.findCaseInsensitive(asked);
  return canonicalPath(app, exact && !exact.isFolder ? asked : withExt(asked, 'md'));
}

/** Other files that move along when a note is renamed, as `renameWithAttachments` decides it. */
async function attachmentMoves(app: App, from: string, to: string): Promise<{ from: string; to: string }[]> {
  const { attachmentsFollowNote, attachmentLocation, attachmentFolder } = app.settings.store.files;
  if (!attachmentsFollowNote || !isMarkdown(from) || !(attachmentLocation === 'note' || attachmentFolder.includes('{{notename}}'))) return [];
  try {
    const { planAttachmentMove } = await import('@/features/attachments/follow');
    return (await planAttachmentMove(app, from, to)).moves;
  } catch (err) {
    // The reason can name excluded files, so the agent does not get it.
    console.warn('Planning the attachment move failed', err);
    throw new ToolError('The attachments of this note could not be checked or moved. Rename it yourself in the file explorer.');
  }
}

export function renameNoteTool(): VaultTool {
  return defineTool({
    name: 'rename_note',
    kind: 'write',
    description: 'Renames or moves a note and rewrites every link to it. Always use this instead of a shell `mv`, which breaks links.',
    inputSchema: objectSchema({ from: stringProp('Current vault path.'), to: stringProp('New vault path.') }, ['from', 'to']),
    targets: (input, app) =>
      targetsOf(() => {
        const from = renameSource(app, input);
        return [from, withExt(pathInput(input, 'to'), extname(from))];
      }),
    async run(app, input, ctx) {
      const asked = pathInput(input, 'from');
      const real = renameSource(app, input);
      assertVisible(ctx, real, asked);
      const entry = app.vault.get(real);
      if (!entry || entry.isFolder) throw new ToolError(`"${asked}" does not exist.`);
      const from = entry.path;
      let to = withExt(pathInput(input, 'to'), entry.ext);
      const sameKind = isMarkdown(entry.path) ? isMarkdown(to) : extname(to) === entry.ext;
      if (!sameKind) throw new ToolError(`The new path must keep the ".${entry.ext}" extension.`);
      const caseOnly = to.toLowerCase() === entry.path.toLowerCase();
      if (caseOnly) {
        if (to === entry.path) throw new ToolError('The new path is the same as the old one.');
        assertVisible(ctx, to);
      } else {
        to = newPath(app, ctx, to);
        await assertFree(app, to);
      }
      // The rename saves open editors before it plans, so unsaved links have to count in this plan too.
      try {
        for (const leaf of app.workspace.leaves()) await leaf.editor?.save?.();
      } catch (err) {
        // The reason can name an excluded note.
        console.warn('Saving the open notes before a rename failed', err);
        throw new ToolError('The open notes could not be saved, so the note was not renamed.');
      }
      const moves = await attachmentMoves(app, entry.path, to);
      if (moves.some((m) => ctx.isExcluded(m.from) || ctx.isExcluded(m.to))) {
        throw new ToolError('Renaming this note would move attachments into or out of a folder that is excluded from the agent. Rename it yourself in the file explorer.');
      }
      // Moving attachments rewrites links even when the setting is off.
      if (moves.length || app.settings.store.files.alwaysUpdateLinks) {
        await metadataIdle(app.metadata);
        if ([entry.path, ...moves.map((m) => m.from)].some((p) => app.metadata.backlinks(p).some((b) => ctx.isExcluded(b.source)))) {
          throw new ToolError('Renaming this note would change links in notes that are excluded from the agent. Rename it yourself in the file explorer.');
        }
      }
      // Detached: moving an attached folder too would change files the approval prompt did not name.
      // The rename makes its own plan, and an edit since the check above can have changed it.
      let strayed = false;
      const offRename = app.vault.on('rename', (moved, old) => {
        strayed ||= ctx.isExcluded(old) || ctx.isExcluded(moved.path);
      });
      let changed: number;
      try {
        changed = await app.files.rename(from, to, { detachFolderNote: true });
      } catch (err) {
        if (!strayed) throw err;
        console.warn('Renaming a note with excluded attachments failed', err);
        throw new ToolError('The rename failed after it touched files that are excluded from the agent. Tell the user to check the attachments of this note.');
      } finally {
        offRename();
      }
      if (strayed) {
        throw new ToolError('The note was renamed, but links changed meanwhile, so an attachment moved into or out of a folder that is excluded from the agent. Tell the user to check it.');
      }
      // The user can decline a move of many attachments, which leaves the note in place.
      if (!app.vault.exists(to)) throw new ToolError('The user cancelled the rename.');
      const attachments = moves.length ? ` ${moves.length} ${moves.length === 1 ? 'attachment' : 'attachments'} moved with it.` : '';
      return `Renamed ${from} to ${to}. Links rewritten in ${changed} ${changed === 1 ? 'file' : 'files'}.${attachments}`;
    },
  });
}

export function createNoteTool(): VaultTool {
  return defineTool({
    name: 'create_note',
    kind: 'write',
    description: 'Creates a new note with the given content. It never overwrites an existing file.',
    inputSchema: objectSchema({ path: stringProp('Vault path of the new note.'), content: stringProp('Full Markdown text.') }, ['path', 'content']),
    targets: (input) => targetsOf(() => [withExt(pathInput(input, 'path'), 'md')]),
    async run(app, input, ctx) {
      if (typeof input.content !== 'string') throw new ToolError('"content" must be a string.');
      const path = newPath(app, ctx, withExt(pathInput(input, 'path'), 'md'));
      if (!CREATABLE.has(extname(path))) throw new ToolError('Only notes, canvases and bases can be created.');
      await assertFree(app, path);
      const folder = dirname(path);
      if (folder) await app.vault.createFolder(folder);
      await app.vault.create(path, input.content);
      return `Created ${path}.`;
    },
  });
}

export function updateFrontmatterTool(): VaultTool {
  return defineTool({
    name: 'update_frontmatter',
    kind: 'write',
    description:
      'Sets or removes frontmatter properties of a note, leaving the rest of the file byte for byte. Prefer it to editing the YAML by hand.',
    inputSchema: objectSchema(
      {
        path: stringProp('Vault path of the note.'),
        set: { type: 'object', description: 'Properties to add or replace.' },
        remove: { type: 'array', items: { type: 'string' }, description: 'Property names to delete.' },
      },
      ['path'],
    ),
    targets: (input) => targetsOf(() => [withExt(pathInput(input, 'path'), 'md')]),
    async run(app, input, ctx) {
      const asked = pathInput(input, 'path');
      const set = input.set ?? {};
      const remove = input.remove ?? [];
      if (!isObject(set)) throw new ToolError('"set" must be an object.');
      if (!Array.isArray(remove) || !remove.every((k): k is string => typeof k === 'string')) {
        throw new ToolError('"remove" must be a list of property names.');
      }
      const keys = Object.keys(set);
      if (!keys.length && !remove.length) throw new ToolError('Give "set" or "remove".');
      if (keys.includes('__proto__')) throw new ToolError('"__proto__" is not a usable property name.');
      if (remove.some((k) => keys.includes(k))) throw new ToolError('A property cannot be both set and removed.');
      const path = canonicalPath(app, withExt(asked, 'md'));
      assertVisible(ctx, path, asked);
      const entry = app.vault.get(path);
      if (!entry || entry.isFolder) throw new ToolError(`"${asked}" does not exist.`);
      if (!isMarkdown(path)) throw new ToolError(`"${path}" is not a Markdown note.`);
      await app.files.processFrontmatter(path, (fm) => {
        for (const key of keys) fm[key] = set[key];
        for (const key of remove) delete fm[key];
      });
      return `Updated properties of ${path}.`;
    },
  });
}
