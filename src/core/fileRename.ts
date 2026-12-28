import type { App } from './app';
import { encodeMarkdownLinkPath, linkPathSpan } from './links';
import { metadataEventsApplied, metadataFileIndex, metadataIdle, resolvesThroughAlias } from './metadata';
import { applyCanvasEdits, isCanvasFileRef } from './metadata/canvasRewrite';
import { isCanvasPath, isDiagramPath } from './metadata/sourceFormat';
import type { LinkRef } from './metadata/types';
import { basename, dirname, isInside, isMarkdown, joinPath, normalizePath, relativePath, stripExt } from './path';
import { mapLimit } from '@/platform/concurrency';
import { yieldTask } from './yieldTask';
import { folderNotePath, folderNote, folderForNote } from './folderNotes';

export const REWRITE_CONCURRENCY = 8;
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
export function newLinkpath(
  ref: LinkRef,
  oldSource: string,
  oldTarget: string,
  newSource: string,
  newTarget: string,
  resolve: (linkpath: string, source: string) => string | null,
): string {
  const written = ref.path.replace(/\\/g, '/');
  if (written.endsWith('/')) {
    if (written.startsWith('./') || written.startsWith('../')) {
      const target = relativePath(dirname(newSource), newTarget + '/');
      return target.startsWith('../') ? target : './' + target;
    }
    return (written.startsWith('/') ? '/' : '') + newTarget + '/';
  }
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

export function linkEdit(ref: LinkRef, linkpath: string): { from: string; to: string } | null {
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

export type FileApp = Pick<App, 'vault' | 'metadata' | 'settings' | 'ui'>;

export interface RenameResult {
  changed: number;
  skipped: string[];
}

type Process = FileApp['vault']['process'];

export async function renameFile(app: FileApp, path: string, newPath: string, detach = false, forceLinks = false, process?: Process): Promise<number> {
  const { changed, skipped } = await renameFileWithResult(app, path, newPath, detach, forceLinks, process);
  if (skipped.length) app.ui.notice(`Could not update diagram links in ${skipped.join(', ')}.`, { timeout: 10000 });
  return changed;
}

/** `forceLinks` overrides the link setting. A custom `process` lets callers record changes for undo. */
export async function renameFileWithResult(app: FileApp, path: string, newPath: string, detach = false, forceLinks = false, process = app.vault.process.bind(app.vault)): Promise<RenameResult> {
  const { vault, metadata, settings } = app;
  const files = () => settings.store.files;

  newPath = normalizePath(newPath);
  const entry = vault.get(path);
  if (!entry) throw new Error(`"${path}" does not exist`);
  if (path === newPath) return { changed: 0, skipped: [] };
  const attached = !entry.isFolder && !detach ? folderForNote(vault, files(), path) : null;
  if (attached && dirname(path) === dirname(newPath) && isMarkdown(newPath)) {
    const nextFolder = joinPath(dirname(attached), stripExt(basename(newPath)));
    if (nextFolder !== attached && await app.ui.confirm({
      title: 'Rename folder too?',
      message: `Rename "${basename(attached)}" to "${basename(nextFolder)}" and keep its folder note attached? Choosing Cancel renames only the note.`,
      confirmLabel: 'Rename folder',
    })) return renameFileWithResult(app, attached, nextFolder, false, forceLinks, process);
  }
  const note = entry.isFolder ? folderNote(vault, files(), path) : null;
  const carried = note ? newPath + note.slice(path.length) : null;
  const renamedNote = note ? folderNotePath(newPath, files()) : null;
  if (note && renamedNote && carried !== renamedNote) {
    const collision = vault.findCaseInsensitive(path + renamedNote.slice(newPath.length));
    if (collision && collision.path !== note) throw new Error(`"${renamedNote}" already exists`);
  }
  const move = async () => {
    await vault.rename(path, newPath);
    if (carried && renamedNote && carried !== renamedNote) {
      try { await vault.rename(carried, renamedNote); }
      catch (err) {
        await vault.rename(newPath, path);
        throw err;
      }
    }
  };
  if (!forceLinks && !files().alwaysUpdateLinks) {
    await move();
    return { changed: 0, skipped: [] };
  }
  await metadataIdle(metadata);
  const moved = new Map<string, string>();
  if (entry.isFolder) {
    for (const f of vault.all()) if (isInside(f.path, path)) moved.set(f.path, newPath + f.path.slice(path.length));
    if (note && renamedNote) moved.set(note, renamedNote);
  } else moved.set(path, newPath);

  const work = new Map<string, PendingLink[]>();
  const seen = new Set<LinkRef>();
  const add = (source: string, ref: LinkRef, target: string) => {
    // An alias link names the note independently of its file name, so its text stays as written.
    if (seen.has(ref) || resolvesThroughAlias(metadata, ref.path, source)) return;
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
    for (const { source, refs } of metadata.backlinks(oldTarget)) {
      if (isDiagramPath(source)) continue;
      for (const ref of refs) add(source, ref, metadata.resolve(ref.path, source) ?? oldTarget);
    }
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

  const index = metadataFileIndex(metadata);
  const rewrite = index?.diagrams.size && await (await import('./metadata/diagramRewrite')).prepareDiagramRename(app, index, moved, process, pause);
  await move();
  await metadataEventsApplied(metadata);

  if (!rewrite && typeof window !== 'undefined' && [...work.keys()].some(isCanvasPath)) {
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.all(pending);
  }

  let count = 0;
  let failure: { error: unknown } | undefined;
  // Each source file is rewritten once, so the writes can overlap.
  await mapLimit([...work], REWRITE_CONCURRENCY, async ([oldSource, items]) => {
    const source = moved.get(oldSource) ?? oldSource;
    const edits: { ref: LinkRef; from: string; to: string }[] = [];
    // Canvas links have no text positions; they are rewritten through the parsed JSON instead.
    const canvas = isCanvasPath(source);
    for (const { ref, target } of items) {
      const newTarget = moved.get(target) ?? target;
      if (canvas && isCanvasFileRef(ref)) {
        if (ref.path !== newTarget) edits.push({ ref, from: ref.path, to: newTarget });
        continue;
      }
      // A link that named the file is rewritten even when an alias still catches the old name.
      if (metadata.resolve(ref.path, source) === newTarget && !resolvesThroughAlias(metadata, ref.path, source)) continue;
      let lp = newLinkpath(ref, oldSource, target, source, newTarget, (l, s) => metadata.resolve(l, s));
      if (vault.get(newTarget)?.isFolder && metadata.resolve(lp, source) !== newTarget) {
        lp = '/' + newTarget + '/';
        if (metadata.resolve(lp, source) !== newTarget) throw new Error(`Could not update folder link to "${newTarget}".`);
      }
      const e = linkEdit(ref, lp);
      if (e && e.from !== e.to) edits.push({ ref, ...e });
    }
    if (!edits.length || !vault.get(source)) return;
    let changed = false;
    await process(source, (text) => {
      const next = canvas ? applyCanvasEdits(text, edits) : applyEdits(text, edits);
      changed = next !== text;
      return next;
    }).catch((error: unknown) => { failure ??= { error }; });
    if (changed) count++;
  });
  const diagrams = rewrite ? await rewrite() : { changed: 0, skipped: [] };
  if (failure) throw failure.error;
  return { changed: count + diagrams.changed, skipped: diagrams.skipped };
}
