import type { App } from './app';
import type { FileManager } from './files';
import { encodeMarkdownLinkPath, linkPathSpan } from './links';
import { metadataEventsApplied, metadataIdle } from './metadata';
import type { LinkRef } from './metadata/types';
import { basename, dirname, isInside, isMarkdown, joinPath, normalizePath, relativePath, stripExt } from './path';
import type { VaultEntry } from './vault';
import { mapLimit } from '@/platform/concurrency';
import { yieldTask } from './yieldTask';

const REWRITE_CONCURRENCY = 8;
const SLICE_MS = 12;

interface PendingLink {
  ref: LinkRef;
  /** Path the link resolved to before the move. */
  target: string;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function sameFile(candidate: string, target: string): boolean {
  const c = candidate.toLowerCase();
  const t = target.toLowerCase();
  return c === t || c + '.md' === t;
}

/**
 * New link target text for `ref`, written in the style the link already uses: a bare name stays a
 * bare name when that still resolves, a relative path stays relative, a vault path stays a vault path.
 */
function newLinkpath(
  ref: LinkRef,
  oldSource: string,
  oldTarget: string,
  newSource: string,
  newTarget: string,
  resolve: (linkpath: string, source: string) => string | null,
): string {
  const written = ref.path.replace(/\\/g, '/');
  const keepMd = !isMarkdown(newTarget) || /\.(md|markdown)$/i.test(written);
  const strip = (p: string) => (keepMd ? p : stripExt(p));
  if (written.startsWith('/')) return '/' + strip(newTarget);
  const relative = () => {
    const r = strip(relativePath(dirname(newSource), newTarget));
    return written.startsWith('./') && !r.startsWith('../') ? './' + r : r;
  };
  if (written.startsWith('./') || written.startsWith('../')) return relative();
  if (!written.includes('/')) {
    const bare = strip(basename(newTarget));
    return resolve(bare, newSource) === newTarget ? bare : strip(newTarget);
  }
  if (sameFile(normalizePath(written), oldTarget)) return strip(newTarget);
  if (sameFile(joinPath(dirname(oldSource), written), oldTarget)) return relative();
  return strip(newTarget);
}

function linkEdit(ref: LinkRef, linkpath: string): { from: string; to: string } | null {
  const span = linkPathSpan(ref.original, ref.markdown);
  if (!span) return null;
  const raw = ref.markdown && !span.angle ? encodeMarkdownLinkPath(linkpath) : linkpath;
  return { from: ref.original, to: ref.original.slice(0, span.start) + raw + ref.original.slice(span.end) };
}

/** Applies link replacements, checking each recorded position against the current text first. */
function applyEdits(text: string, items: { ref: LinkRef; from: string; to: string }[]): string {
  const edits: Edit[] = [];
  for (const { ref, from, to } of items) {
    if (ref.frontmatterKey !== undefined) {
      const end = ref.pos.end;
      for (let i = text.indexOf(from, ref.pos.start); i >= 0 && i + from.length <= end; i = text.indexOf(from, i + from.length)) {
        edits.push({ start: i, end: i + from.length, text: to });
      }
      continue;
    }
    let start = ref.pos.start;
    if (text.slice(start, start + from.length) !== from) {
      // The file changed since it was indexed; fall back to the occurrence nearest the old position.
      const before = text.lastIndexOf(from, start);
      const after = text.indexOf(from, start);
      if (before < 0 && after < 0) continue;
      start = before < 0 ? after : after < 0 ? before : start - before <= after - start ? before : after;
    }
    edits.push({ start, end: start + from.length, text: to });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  let floor = Infinity;
  for (const e of edits) {
    if (e.end > floor) continue;
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    floor = e.start;
  }
  return out;
}

export function createFileManager(app: Pick<App, 'vault' | 'metadata' | 'settings' | 'ui'>): FileManager {
  const { vault, metadata, settings } = app;
  const files = () => settings.store.files;

  async function ensureFolder(folder: string): Promise<void> {
    if (folder && !vault.exists(folder)) await vault.createFolder(folder);
  }

  const fm: FileManager = {
    async rename(path, newPath) {
      newPath = normalizePath(newPath);
      const entry = vault.get(path);
      if (!entry) throw new Error(`"${path}" does not exist`);
      if (!files().alwaysUpdateLinks) {
        await vault.rename(path, newPath);
        return 0;
      }
      await metadataIdle(metadata);
      const moved = new Map<string, string>();
      if (entry.isFolder) {
        for (const f of vault.files()) if (isInside(f.path, path)) moved.set(f.path, newPath + f.path.slice(path.length));
      } else moved.set(path, newPath);

      const work = new Map<string, PendingLink[]>();
      const seen = new Set<LinkRef>();
      const add = (source: string, ref: LinkRef, target: string) => {
        if (seen.has(ref)) return;
        seen.add(ref);
        let list = work.get(source);
        if (!list) work.set(source, (list = []));
        list.push({ ref, target });
      };
      // A big folder has thousands of sources to scan; yielding between slices keeps frames short.
      let slice = performance.now();
      const pause = async () => {
        if (performance.now() - slice < SLICE_MS) return;
        await yieldTask();
        slice = performance.now();
      };
      for (const oldTarget of moved.keys()) {
        await pause();
        for (const bl of metadata.backlinks(oldTarget)) for (const ref of bl.refs) add(bl.source, ref, oldTarget);
      }
      for (const oldSource of moved.keys()) {
        await pause();
        const cache = isMarkdown(oldSource) ? metadata.getCache(oldSource) : undefined;
        if (!cache) continue;
        for (const ref of [...cache.links, ...cache.embeds]) {
          if (!ref.path) continue;
          const t = metadata.resolve(ref.path, oldSource);
          if (t) add(oldSource, ref, t);
        }
      }

      await vault.rename(path, newPath);
      await metadataEventsApplied(metadata);

      let count = 0;
      // Each source file is rewritten once, so the writes can overlap.
      await mapLimit([...work], REWRITE_CONCURRENCY, async ([oldSource, items]) => {
        const source = moved.get(oldSource) ?? oldSource;
        const edits: { ref: LinkRef; from: string; to: string }[] = [];
        for (const { ref, target } of items) {
          const newTarget = moved.get(target) ?? target;
          if (metadata.resolve(ref.path, source) === newTarget) continue;
          const lp = newLinkpath(ref, oldSource, target, source, newTarget, (l, s) => metadata.resolve(l, s));
          const e = linkEdit(ref, lp);
          if (e && e.from !== e.to) edits.push({ ref, ...e });
        }
        if (!edits.length || !vault.get(source)) return;
        let changed = false;
        await vault.process(source, (text) => {
          const next = applyEdits(text, edits);
          changed = next !== text;
          return next;
        });
        if (changed) count++;
      });
      return count;
    },

    async delete(path) {
      const entry = vault.get(path);
      if (!entry) return false;
      if (files().confirmDelete) {
        const ok = await app.ui.confirm({
          title: entry.isFolder ? 'Delete folder' : 'Delete file',
          message: entry.isFolder ? `Delete "${entry.name}" and everything in it?` : `Delete "${entry.name}"?`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return false;
      }
      await vault.delete(path, files().trash);
      return true;
    },

    newNoteFolder(sourcePath) {
      const f = files();
      if (f.newFileLocation === 'current') return sourcePath ? dirname(sourcePath) : '';
      if (f.newFileLocation === 'folder') return normalizePath(f.newFileFolder);
      return '';
    },

    async createNote(opts = {}) {
      const folder = normalizePath(opts.folder ?? fm.newNoteFolder(opts.sourcePath));
      await ensureFolder(folder);
      const name = (opts.name ?? 'Untitled').replace(/\.md$/i, '');
      const path = vault.availablePath(folder, name, 'md');
      return vault.create(path, opts.content ?? '');
    },

    attachmentPath(fileName, sourcePath) {
      const f = files();
      let folder = '';
      if (f.attachmentLocation === 'folder') folder = normalizePath(f.attachmentFolder);
      else if (f.attachmentLocation === 'current') folder = dirname(sourcePath);
      else if (f.attachmentLocation === 'subfolder') folder = joinPath(dirname(sourcePath), f.attachmentFolder || 'attachments');
      const name = basename(fileName);
      const dot = name.lastIndexOf('.');
      const base = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot + 1) : '';
      return vault.availablePath(folder, base, ext);
    },

    async saveAttachment(fileName, data, sourcePath): Promise<VaultEntry> {
      const path = fm.attachmentPath(fileName, sourcePath);
      await ensureFolder(dirname(path));
      return vault.create(path, data);
    },

    async append(path, text) {
      if (!vault.get(path)) {
        await ensureFolder(dirname(path));
        await vault.create(path, text);
        return;
      }
      await vault.process(path, (old) => (old && !old.endsWith('\n') ? `${old}\n${text}` : old + text));
    },

    async processFrontmatter(path, fn) {
      const { updateFrontmatter } = await import('./frontmatter');
      await vault.process(path, (text) => updateFrontmatter(text, fn));
    },
  };
  return fm;
}
