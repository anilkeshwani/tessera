import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { encryptedReader } from '@/core/encryptedReader';
import { folderNote } from '@/core/folderNotes';
import { loadBases, loadCanvas, loadDiagramEmbed, parseLinktext, parseMarkdown, resolveSubpath } from '@/editor/deps';
import { openDocs } from '@/editor/doc/openDocs';
import { embedKind, parseEmbedSize, parseWikilinkInner, wikilinkDisplay } from '@/editor/syntax/patterns';
import { lucideIcon } from './icons';
import { watchImageErrors } from './images';
import { getMarkdownIt } from './markdown';
import { renderMarkdown } from './render';
import type { RenderHandle } from './types';

export const MAX_EMBED_DEPTH = 4;

export interface EmbedOptions {
  alias?: string;
  /** Nesting depth of this embed: 1 for an embed inside a top-level note. */
  depth?: number;
  visited?: Set<string>;
  /**
   * Note embeds only: `onEdit` adds an Edit button to the header that opens the embed for editing
   * in place; `readOnly` instead shows why it cannot be edited here.
   */
  edit?: { onEdit?: () => void; readOnly?: string };
  /** Called after the embed renders again because its note changed. */
  onUpdate?: () => void;
}

export interface LinkTargetOptions extends EmbedOptions {
  static?: boolean;
  /** Show a header link that opens the target (embeds), or not (hover cards). */
  header?: boolean;
  frontmatter?: 'visible' | 'collapsed' | 'hidden' | 'source';
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function openOnClick(app: App, link: HTMLElement, linktext: string, sourcePath: string): void {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    // The parent render delegates clicks on the same container; one open is enough.
    e.stopPropagation();
    void app.workspace.openLink(linktext, sourcePath, { target: e.metaKey || e.ctrlKey ? 'tab' : 'current' }).catch((err) => console.error(err));
  });
}

function message(container: HTMLElement, cls: string, text: string): void {
  container.classList.add('is-error');
  container.replaceChildren(el(container.ownerDocument, 'div', `md-embed-message ${cls}`, text));
}

/**
 * Renders the target of `linktext` into `container`: images, audio, video, PDFs, notes, heading
 * sections and blocks. Used by embeds and hover cards.
 */
export function renderLinkTarget(app: App, linktext: string, sourcePath: string, container: HTMLElement, opts: LinkTargetOptions = {}): RenderHandle {
  const doc = container.ownerDocument;
  const depth = opts.depth ?? 1;
  const visited = opts.visited ?? new Set([sourcePath]);
  let child: RenderHandle | null = null;
  let unmount: (() => void) | null = null;
  let disposed = false;
  /** Resolved path of a note target, which re-renders when that note's open document changes. */
  let watched: string | null = null;

  const run = async (): Promise<void> => {
    const { path, subpath } = parseLinktext(linktext);
    let target = path ? app.metadata.resolve(path, sourcePath) : sourcePath;
    if (target && app.vault.get(target)?.isFolder) {
      const note = folderNote(app.vault, app.settings.store.files, target);
      if (note) target = note;
      else {
        const children = app.vault.childrenOf(target);
        const list = el(doc, 'ul', 'md-folder-children');
        for (const entry of children.slice(0, 12)) {
          const item = el(doc, 'li');
          const link = el(doc, 'a', 'internal-link', entry.isFolder ? `${entry.name}/` : entry.stem);
          const href = entry.path + (entry.isFolder ? '/' : '');
          const url = './' + href.split('/').map(encodeURIComponent).join('/');
          if (getMarkdownIt({ breaks: !app.settings.store.editor.strictLineBreaks }).validateLink(url)) link.setAttribute('href', url);
          link.dataset.href = href;
          if (!opts.static) openOnClick(app, link, href, sourcePath);
          item.append(link);
          list.append(item);
        }
        container.replaceChildren(list);
        if (!children.length) container.append(el(doc, 'p', '', 'This folder is empty.'));
        if (children.length > 12) container.append(el(doc, 'p', '', `${children.length - 12} more items`));
        return;
      }
    }
    const display = opts.alias && !parseEmbedSize(opts.alias) ? opts.alias : wikilinkDisplay(parseWikilinkInner(linktext));
    container.classList.add('internal-embed');
    if (!target) {
      // Shown inline as an unresolved link with a small badge; clicking it creates the note.
      container.classList.add('is-unresolved');
      const missing = el(doc, 'span', 'md-embed-missing');
      missing.title = `"${display}" not found. Click to create it.`;
      const link = el(doc, 'a', 'internal-link is-unresolved md-embed-create', display);
      link.dataset.href = linktext;
      link.setAttribute('href', linktext);
      if (!opts.static) openOnClick(app, link, linktext, sourcePath);
      missing.append(link, el(doc, 'span', 'md-embed-missing-badge', 'missing'));
      container.replaceChildren(missing);
      return;
    }
    const kind = embedKind(target);
    container.dataset.embedKind = kind;
    container.classList.add('is-loaded', `mod-${kind}`);
    const size = parseEmbedSize(opts.alias);

    if (kind === 'pdf') {
      const host = el(doc, 'div', 'md-embed-pdf');
      container.replaceChildren(host);
      const { renderPdfEmbed } = await import('@/features/pdf/embed');
      if (disposed) return;
      unmount = renderPdfEmbed(app, host, target, subpath, { static: opts.static, sourcePath });
      return;
    }
    if (kind === 'image' || kind === 'audio' || kind === 'video') {
      const url = await app.vault.resourceUrl(target);
      if (disposed) return;
      if (kind === 'image') {
        const img = el(doc, 'img');
        img.src = url;
        img.alt = opts.alias && !size ? opts.alias : basename(target);
        img.loading = 'lazy';
        img.decoding = 'async';
        if (size?.width) img.width = size.width;
        if (size?.height) img.height = size.height;
        watchImageErrors(img);
        container.replaceChildren(img);
      } else {
        const media = el(doc, kind === 'audio' ? 'audio' : 'video');
        media.controls = true;
        media.preload = 'metadata';
        media.src = url;
        if (media instanceof HTMLVideoElement && size?.width) media.width = size.width;
        if (media instanceof HTMLVideoElement && size?.height) media.height = size.height;
        container.replaceChildren(media);
      }
      return;
    }

    const ext = target.slice(target.lastIndexOf('.') + 1).toLowerCase();
    if (kind === 'other' && (ext === 'base' || ext === 'canvas')) {
      container.classList.add(`mod-${ext}`);
      const host = el(doc, 'div', `md-embed-${ext}`);
      container.replaceChildren(host);
      if (ext === 'base') {
        const { renderBaseEmbed } = await loadBases();
        if (disposed) return;
        const view = subpath.replace(/^#/, '').trim();
        unmount = renderBaseEmbed(app, host, { path: target, view: view || undefined, sourcePath });
      } else {
        const { renderCanvasEmbed } = await loadCanvas();
        if (disposed) return;
        unmount = renderCanvasEmbed(app, host, { path: target });
      }
      return;
    }

    // An encrypted note shows its text only while unlocked, and never in an export or a print.
    let encrypted: string | null = null;
    if (/\.md\.age$/i.test(target)) {
      const read = opts.static ? undefined : encryptedReader(app);
      encrypted = read ? await read(target).catch(() => null) : null;
      if (disposed) return;
      if (encrypted === null) {
        const card = el(doc, 'div', 'md-embed-file md-embed-locked');
        card.append(lucideIcon('lock'), el(doc, 'span', 'md-embed-file-name', display || basename(target).slice(0, -7)), el(doc, 'span', 'md-embed-locked-label', 'Locked'));
        if (!opts.static) {
          card.classList.add('is-clickable');
          openOnClick(app, card, linktext, sourcePath);
        }
        container.replaceChildren(card);
        return;
      }
    }

    if (kind === 'other' && (ext === 'drawio' || ext === 'dio')) {
      container.classList.add('mod-diagram');
      const host = el(doc, 'div', 'md-embed-diagram');
      container.replaceChildren(host);
      const { renderDiagramEmbed } = await loadDiagramEmbed();
      if (disposed) return;
      const embed = renderDiagramEmbed(app, host, { path: target, page: subpath.replace(/^#/, '').trim() || undefined, eager: opts.static });
      unmount = embed.dispose;
      if (!opts.static) openOnClick(app, host, linktext, sourcePath);
      // One-shot renders (export, rich copy, slides) render off screen and wait for the image.
      else await embed.ready;
      return;
    }

    if (kind === 'other' && encrypted === null) {
      const card = el(doc, 'div', 'md-embed-file');
      card.append(lucideIcon('file'), el(doc, 'span', 'md-embed-file-name', basename(target)));
      if (!opts.static) {
        card.classList.add('is-clickable');
        openOnClick(app, card, linktext, sourcePath);
      }
      container.replaceChildren(card);
      return;
    }

    const key = target + subpath;
    if (visited.has(key)) return message(container, 'md-embed-cycle', `Embed cycle: "${display}" is already shown above.`);
    if (depth > MAX_EMBED_DEPTH) return message(container, 'md-embed-depth', 'Embeds nested too deeply.');

    if (!opts.static) watched = target;
    // An open note shows its unsaved text.
    const model = openDocs(app)?.get(target);
    if (model) await model.loaded;
    if (disposed) return;
    const live = model && !model.loadError && !model.disposed ? model : null;
    let text = encrypted ?? (live ? live.doc.toString() : await app.vault.read(target));
    if (disposed) return;
    let lineOffset = 0;
    if (subpath) {
      // Parsed from the text being shown: the index can lag a save by a moment, and its offsets would then cut the wrong range.
      const cache = parseMarkdown(text);
      const sub = cache ? resolveSubpath(cache, subpath) : null;
      if (!sub) return message(container, 'md-embed-missing-section', `"${subpath.replace(/^#\^?/, '')}" not found in "${basename(target)}".`);
      text = text.slice(sub.pos.start, sub.pos.end);
      lineOffset = sub.pos.line;
    }

    const wrap = el(doc, 'div', 'md-embed');
    if (opts.header !== false) {
      const header = el(doc, 'div', 'md-embed-header');
      const link = el(doc, 'a', 'internal-link md-embed-link');
      link.dataset.href = linktext;
      link.setAttribute('href', linktext);
      link.append(el(doc, 'span', 'md-embed-title', display), lucideIcon('external-link', 14));
      if (!opts.static) openOnClick(app, link, linktext, sourcePath);
      header.append(link);
      if (!opts.static && opts.edit?.onEdit && target !== sourcePath) {
        const onEdit = opts.edit.onEdit;
        const edit = el(doc, 'button', 'md-embed-action md-embed-edit');
        edit.type = 'button';
        edit.title = `Edit ${display} here`;
        edit.append(lucideIcon('pencil', 14), doc.createTextNode('Edit'));
        edit.addEventListener('mousedown', (e) => e.preventDefault());
        edit.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onEdit();
        });
        header.append(edit);
      } else if (opts.edit?.readOnly) {
        const badge = el(doc, 'span', 'md-embed-readonly', 'Read-only');
        badge.title = opts.edit.readOnly;
        header.append(badge);
      }
      wrap.append(header);
    }
    const content = el(doc, 'div', 'md-embed-content');
    wrap.append(content);
    container.replaceChildren(wrap);
    child = renderMarkdown(app, text, target, content, {
      depth,
      visited: new Set([...visited, key]),
      frontmatter: opts.frontmatter ?? 'hidden',
      lineOffset,
      static: opts.static,
    });
    if (disposed) child.dispose();
    await child.done;
  };

  const fail = (err: unknown) => {
    if (!disposed) message(container, 'md-embed-failed', `Could not load "${linktext}": ${err instanceof Error ? err.message : String(err)}`);
  };
  const done = run().catch(fail);

  // Edits to the embedded note anywhere in the app (another view, an embed editor) show here.
  const win = doc.defaultView;
  let rerender: ReturnType<typeof setTimeout> | undefined;
  const onDocChanged = (e: Event) => {
    if (disposed || !watched || (e as CustomEvent<{ path: string }>).detail?.path !== watched) return;
    clearTimeout(rerender);
    rerender = setTimeout(() => {
      if (disposed) return;
      const content = container.querySelector<HTMLElement>('.md-embed-content');
      const scroll = content?.scrollTop ?? 0;
      child?.dispose();
      child = null;
      container.classList.remove('is-error', 'is-unresolved');
      void run().catch(fail).then(() => {
        const next = container.querySelector<HTMLElement>('.md-embed-content');
        if (next && scroll) next.scrollTop = scroll;
        opts.onUpdate?.();
      });
    }, 30);
  };
  if (!opts.static) win?.addEventListener('tessera:doc-changed', onDocChanged);

  return {
    done,
    ensureLine: (line) => child?.ensureLine(line) ?? null,
    findSubpath: (sub) => child?.findSubpath(sub) ?? null,
    dispose() {
      disposed = true;
      clearTimeout(rerender);
      win?.removeEventListener('tessera:doc-changed', onDocChanged);
      child?.dispose();
      unmount?.();
      unmount = null;
    },
  };
}

/** Renders an embed `![[linktext]]` into `container` (live preview and reading view). */
export function renderEmbed(app: App, linktext: string, sourcePath: string, container: HTMLElement, opts: EmbedOptions & { static?: boolean } = {}): RenderHandle {
  return renderLinkTarget(app, linktext, sourcePath, container, { ...opts, header: true });
}
