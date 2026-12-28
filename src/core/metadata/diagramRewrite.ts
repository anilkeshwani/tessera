import { decodePagePayload, DEFAULT_LIMITS, readDiagram } from '@/features/diagrams/model/reader';
import { encodeAttrValue, parseXml } from '@/features/diagrams/model/xml';
import { mapLimit } from '@/platform/concurrency';
import { linkEdit, newLinkpath, REWRITE_CONCURRENCY, type FileApp, type RenameResult } from '../fileRename';
import { fsErrorCode } from '../remote/fsErrorCode';
import { metadataIdle, packedCache, resolveFile, resolvesThroughAlias, type metadataFileIndex } from './index';
import { parseDiagramLink } from './diagramLinks';
import type { LinkRef } from './types';

interface SpanEdit {
  start: number;
  end: number;
  text: string;
}

export class DiagramRewriteError extends Error {}

function splice(text: string, edits: SpanEdit[]): string {
  if (!edits.length) return text;
  edits.sort((a, b) => a.start - b.start);
  const chunks = [];
  let cursor = 0;
  for (const edit of edits) {
    chunks.push(text.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  chunks.push(text.slice(cursor));
  return chunks.join('');
}

async function encodePage(xml: string): Promise<string> {
  const bytes = new TextEncoder().encode(encodeURIComponent(xml));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const chunks = [];
  for (let at = 0; at < compressed.length; at += 8192) {
    chunks.push(String.fromCharCode(...compressed.subarray(at, at + 8192)));
  }
  return btoa(chunks.join(''));
}

export async function applyDiagramEdits(text: string, editLink: (ref: LinkRef) => string | undefined): Promise<string> {
  const diagram = readDiagram(text);
  if ('error' in diagram) throw new DiagramRewriteError(diagram.message);
  if (diagram.ambiguous) throw new DiagramRewriteError('Diagram IDs are ambiguous.');
  const edits: SpanEdit[] = [];
  for (const page of diagram.pages) {
    const links: SpanEdit[] = [];
    for (const { link, linkSpan } of page.cells) {
      if (!link || !linkSpan) continue;
      const ref = parseDiagramLink(link);
      const updated = ref && editLink(ref);
      if (updated !== undefined && updated !== link) {
        links.push({ start: linkSpan.start, end: linkSpan.end, text: encodeAttrValue(updated, linkSpan.quote) });
      }
    }
    if (!links.length) continue;
    if (!page.compressed) {
      for (const edit of links) edits.push(edit);
      continue;
    }
    const { payloadStart: start, payloadEnd: end } = page;
    const raw = text.slice(start, end);
    // The reader resolves XML entities and ignores comments before inflating the payload.
    const payload = /[<&]/.test(raw)
      ? parseXml('<diagram>' + raw + '</diagram>').children.map((node) => 'text' in node ? node.text : '').join('')
      : raw;
    const xml = decodePagePayload(payload, DEFAULT_LIMITS.maxInflated);
    let encoded: string;
    try {
      encoded = await encodePage(splice(xml, links));
    } catch {
      throw new DiagramRewriteError('Could not compress the updated diagram page.');
    }
    edits.push({ start, end, text: raw.replace(/\S[\s\S]*\S|\S/, () => encoded) });
  }
  const next = splice(text, edits);
  if (edits.length && 'error' in readDiagram(next)) throw new DiagramRewriteError('The updated diagram exceeds a limit or is invalid.');
  return next;
}

async function rewriteDiagram(
  vault: FileApp['vault'],
  source: string,
  process: FileApp['vault']['process'],
  editLink: (ref: LinkRef) => string | undefined,
): Promise<boolean> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const read = async () => {
    const bytes = await vault.readBinary(source);
    try {
      return decoder.decode(bytes);
    } catch {
      throw new DiagramRewriteError('The diagram is not valid UTF-8.');
    }
  };
  const changed = new Error('The diagram changed during the rewrite.');
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await read();
    const next = await applyDiagramEdits(before, editLink);
    if (next === before) return false;
    if (await read() !== before) continue;
    // Some text readers strip the BOM. Compare the bytes above and preserve the BOM in the write.
    const withoutBOM = before.startsWith('\uFEFF') ? before.slice(1) : before;
    try {
      await process(source, (text) => {
        // Throw because process writes even when a transform returns its input.
        if (text !== before && text !== withoutBOM) throw changed;
        return next;
      });
      return true;
    } catch (error) {
      if (error !== changed && fsErrorCode(error) !== 'ECONFLICT') throw error;
    }
  }
  throw new DiagramRewriteError(changed.message);
}

export async function prepareDiagramRename(
  { vault, metadata }: FileApp,
  index: NonNullable<ReturnType<typeof metadataFileIndex>>,
  moved: ReadonlyMap<string, string>,
  process: FileApp['vault']['process'],
  pause: () => Promise<void>,
): Promise<(() => Promise<RenameResult>) | undefined> {
  if (![...index.diagrams].some((path) => !moved.has(path))) return;
  if (typeof window !== 'undefined') {
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.all(pending);
    await metadataIdle(metadata);
  }

  const work = new Map<string, Map<string, string>>();
  for (const oldTarget of moved.keys()) {
    await pause();
    for (const { source, refs } of metadata.backlinks(oldTarget)) {
      if (!index.diagrams.has(source) || moved.has(source)) continue;
      let folders = work.get(source);
      if (!folders) work.set(source, (folders = new Map()));
      for (const ref of refs) {
        if (!ref.path.endsWith('/')) continue;
        const target = metadata.resolve(ref.path, source);
        if (target) folders.set(ref.path, target);
      }
    }
  }
  // An unreadable diagram has no backlinks to tell us what it might cite.
  for (const source of index.diagrams) {
    await pause();
    if (!moved.has(source) && packedCache(metadata, source)?.diagramIncomplete) work.set(source, new Map());
  }
  // A diagram can gain links during the move. Resolve those links against the old paths as well.
  const before = work.size ? {
    paths: new Map(index.paths),
    names: new Map([...index.names].map(([name, paths]) => [name, paths.slice()])),
  } : index;

  return async () => {
    let changed = 0;
    const skipped: string[] = [];
    let failure: { error: unknown } | undefined;
    await mapLimit([...work], REWRITE_CONCURRENCY, async ([source, folders]) => {
      if (!vault.get(source)) return;
      const resolveAfter = (path: string, from: string) => metadata.resolve(path, from);
      try {
        if (await rewriteDiagram(vault, source, process, (ref) => {
          const target = ref.path.endsWith('/') ? folders.get(ref.path) : resolveFile(before, ref.path, source);
          const newTarget = target && moved.get(target);
          if (!target || !newTarget) return;
          if (resolveAfter(ref.path, source) === newTarget && !resolvesThroughAlias(metadata, ref.path, source)) return;
          const path = newLinkpath(ref, source, target, source, newTarget, resolveAfter);
          if (ref.original.startsWith('[[')) return linkEdit(ref, path)?.to;
          const start = ref.original.indexOf(ref.path);
          return ref.original.slice(0, start) + path + ref.original.slice(start + ref.path.length);
        })) changed++;
      } catch (error) {
        if (error instanceof DiagramRewriteError || fsErrorCode(error) === 'ENOENT') skipped.push(source);
        else failure ??= { error };
      }
    });
    if (failure) throw failure.error;
    return { changed, skipped: skipped.sort() };
  };
}
