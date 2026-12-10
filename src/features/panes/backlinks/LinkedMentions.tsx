import { createMemo, createResource, createSignal, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Backlink, LinkRef } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { displayLinkTitle } from '@/editor/displayLink';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList } from '@/ui/primitives';
import { copyToClipboard, FileLabel, isMod, openFileFor, type TextCache } from '../shared/common';
import { TypeChip } from '../shared/linkTypes';
import { contextOf, plainText } from '../shared/snippet';
import './mentionsList.css';

export type BacklinkSort = 'name-asc' | 'name-desc' | 'mtime-desc' | 'count-desc';

export const BACKLINK_SORTS: { value: BacklinkSort; label: string }[] = [
  { value: 'name-asc', label: 'File name (A to Z)' },
  { value: 'name-desc', label: 'File name (Z to A)' },
  { value: 'mtime-desc', label: 'Modified time (new to old)' },
  { value: 'count-desc', label: 'Most links first' },
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Sorts and filters backlinks. The filter matches the source path or the link text. */
export function arrangeBacklinks(app: App, list: Backlink[], sort: BacklinkSort, filter: string): Backlink[] {
  const q = filter.trim().toLowerCase();
  const out = q ? list.filter((b) => b.source.toLowerCase().includes(q) || b.refs.some((r) => r.original.toLowerCase().includes(q))) : [...list];
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  switch (sort) {
    case 'name-desc': return out.sort((a, b) => collator.compare(name(b.source), name(a.source)));
    case 'mtime-desc': return out.sort((a, b) => (app.vault.get(b.source)?.stat.mtime ?? 0) - (app.vault.get(a.source)?.stat.mtime ?? 0));
    case 'count-desc': return out.sort((a, b) => b.refs.length - a.refs.length || collator.compare(name(a.source), name(b.source)));
    default: return out.sort((a, b) => collator.compare(name(a.source), name(b.source)));
  }
}

/** The text around a hit, with the hit marked. Loads the source file on first render. */
export function ContextLine(props: { app?: App; texts: TextCache; path: string; start: number; end: number; line: number; fallback: string; more?: boolean; typed?: boolean }) {
  const linkText = (path: string, subpath: string, alias?: string) => {
    props.app?.titles?.get()?.version();
    return displayLinkTitle(props.app ?? null, { path, subpath, alias, linktext: path + subpath }, props.path);
  };
  const [data] = createResource(
    () => [props.path, props.more] as const,
    async ([p]) => {
      const text = await props.texts.read(p);
      const lines = props.more ? await props.texts.lines(p) : null;
      return { text, lines };
    },
  );
  const ctx = createMemo(() => {
    const d = data();
    if (!d || d.text.length < props.end) return null;
    // The whole source line goes through the Markdown stripper, so links read as their text.
    const ls = d.text.lastIndexOf('\n', props.start - 1) + 1;
    const le = d.text.indexOf('\n', props.end);
    const line = d.text.slice(ls, le < 0 ? d.text.length : le);
    const c = contextOf(line, props.start - ls, props.end - ls, 70, 120, linkText);
    // The type chip already names the field, so drop its `key::` from the text.
    return props.typed ? { ...c, before: c.before.replace(/^\s*[\p{L}\p{N}\p{M} _-]+::\s*/u, '') } : c;
  });
  const near = (delta: number) => {
    const s = plainText(data()?.lines?.[props.line + delta] ?? '', linkText).trim();
    return s ? (s.length > 140 ? `${s.slice(0, 140)}…` : s) : '';
  };
  return (
    <span class="bl-context">
      <Show when={props.more && near(-1)}>
        <span class="bl-context-near">{near(-1)}</span>
      </Show>
      <span class="bl-context-line">
        <Show when={ctx()} fallback={<mark class="bl-hit">{plainText(props.fallback, linkText)}</mark>}>
          {(c) => (
            <>
              {c().before}
              <mark class="bl-hit">{c().hit}</mark>
              {c().after}
            </>
          )}
        </Show>
      </span>
      <Show when={props.more && near(1)}>
        <span class="bl-context-near">{near(1)}</span>
      </Show>
    </span>
  );
}

function refLabel(r: LinkRef): string {
  return r.frontmatterKey && !r.type ? `${r.frontmatterKey}: ${r.original}` : r.original;
}

/** One row of the flattened list: a file heading, or one of its mentions. */
export type MentionRow = { kind: 'file'; b: Backlink } | { kind: 'ref'; b: Backlink; r: LinkRef; last: boolean };

/**
 * Flattens backlinks into list rows, mentions only under open files. Row objects are reused per
 * backlink and link, since the virtual list keys row DOM by item identity.
 */
export function flattenMentions(
  backlinks: Backlink[],
  isOpen: (path: string) => boolean,
  cache: WeakMap<object, MentionRow> = new WeakMap(),
): MentionRow[] {
  const out: MentionRow[] = [];
  for (const b of backlinks) {
    let head = cache.get(b);
    if (!head) cache.set(b, (head = { kind: 'file', b }));
    out.push(head);
    if (!isOpen(b.source)) continue;
    b.refs.forEach((r, i) => {
      let row = cache.get(r);
      if (!row || row.b !== b) cache.set(r, (row = { kind: 'ref', b, r, last: i === b.refs.length - 1 }));
      out.push(row);
    });
  }
  return out;
}

/** Row heights in px. CSS in mentionsList.css (`.bl-vlist`) renders rows at exactly these heights. */
export function mentionRowHeight(row: MentionRow, mobile: boolean, more: boolean): number {
  if (row.kind === 'file') return mobile ? 40 : 26;
  const base = mobile ? 56 : 44;
  return (more ? base + 34 : base) + (row.last ? 6 : 0);
}

/** Linked mentions grouped by source file. Used by the Backlinks pane and the in-document view. */
export function LinkedMentions(props: {
  app: App;
  texts: TextCache;
  backlinks: Backlink[];
  /** All files start collapsed. A file toggled by the user flips this. */
  collapseAll?: boolean;
  more?: boolean;
}) {
  const [flipped, setFlipped] = createSignal<Set<string>>(new Set(), { equals: false });
  const isOpen = (path: string) => (props.collapseAll ? flipped().has(path) : !flipped().has(path));
  const toggle = (path: string) =>
    setFlipped((s) => {
      s.has(path) ? s.delete(path) : s.add(path);
      return s;
    });
  const cache = new WeakMap<object, MentionRow>();
  const rows = createMemo(() => flattenMentions(props.backlinks, isOpen, cache));
  const mobile = () => props.app.workspace.isMobile();
  const heightOf = (row: MentionRow) => mentionRowHeight(row, mobile(), !!props.more);
  const total = createMemo(() => {
    let n = 0;
    for (const r of rows()) n += heightOf(r);
    return n;
  });

  const FileRow = (p: { b: Backlink }) => {
    const b = p.b;
    const menu = (at: MouseEvent | { x: number; y: number }) =>
      props.app.ui.menu(
        [
          { label: 'Open', icon: 'file-text', onClick: () => void props.app.workspace.openFile(b.source) },
          { label: 'Open in new tab', icon: 'external-link', onClick: () => void props.app.workspace.openFile(b.source, { target: 'tab' }) },
          { label: 'Open to the right', icon: 'columns-2', onClick: () => void props.app.workspace.openFile(b.source, { target: 'split-right' }) },
          { label: 'Copy path', icon: 'clipboard', onClick: () => void copyToClipboard(props.app, b.source, 'Path copied') },
        ],
        at,
      );
    return (
      <div class="bl-file" classList={{ 'is-open': isOpen(b.source) }}>
        <div class="bl-file-head" onContextMenu={(e) => { e.preventDefault(); menu(e); }} {...longPress(menu)}>
          <button type="button" class="bl-file-toggle" aria-expanded={isOpen(b.source)} onClick={() => toggle(b.source)}>
            <Icon name="chevron-right" size={14} class="ps-chevron" />
            <FileLabel app={props.app} path={b.source} />
            <span class="ps-count">{b.refs.length}</span>
          </button>
          <button type="button" class="icon-btn bl-open" aria-label={`Open ${b.source}`} onClick={(e) => openFileFor(props.app, b.source, e)}>
            <Icon name="external-link" size={14} />
          </button>
        </div>
      </div>
    );
  };

  const RefRow = (p: { b: Backlink; r: LinkRef; last: boolean }) => {
    const { b, r } = p;
    // A shape in a diagram: the row names the page and shape, and opens the diagram on that shape.
    if (r.diagram) {
      const d = r.diagram;
      return (
        <div class="bl-ref-row" classList={{ 'is-last': p.last }}>
          <button
            type="button"
            class="bl-ref"
            onClick={(e) => openFileFor(props.app, b.source, e, { state: { reveal: { cellId: d.cellId, pageId: d.pageId, pageIndex: d.pageIndex, at: Date.now() } } })}
          >
            <span class="bl-context"><span class="bl-context-line">{`${d.pageName || `Page ${d.pageIndex + 1}`}: `}<mark class="bl-hit">{d.label || '(unlabeled shape)'}</mark></span></span>
          </button>
        </div>
      );
    }
    // Canvas links have no text position, so they show the link itself.
    const bare = r.frontmatterKey !== undefined || b.source.toLowerCase().endsWith('.canvas');
    return (
      <div class="bl-ref-row" classList={{ 'is-last': p.last }}>
        <button
          type="button"
          class="bl-ref"
          onClick={(e) => openFileFor(props.app, b.source, e, bare ? {} : { state: { select: { from: r.pos.start, to: r.pos.end } } })}
        >
          <Show when={r.type}>{(t) => <TypeChip type={t()} />}</Show>
          <Show when={bare} fallback={<ContextLine app={props.app} texts={props.texts} path={b.source} start={r.pos.start} end={r.pos.end} line={r.pos.line} fallback={r.original} more={props.more} typed={!!r.type} />}>
            <span class="bl-context"><span class="bl-context-line"><mark class="bl-hit">{plainText(refLabel(r), (path, subpath, alias) => {
              props.app.titles?.get()?.version();
              return displayLinkTitle(props.app, { path, subpath, alias, linktext: path + subpath }, b.source);
            })}</mark></span></span>
          </Show>
        </button>
      </div>
    );
  };

  return (
    <div class="bl-list bl-vlist-wrap" classList={{ 'is-more': !!props.more }} style={{ height: `min(${total()}px, 70vh)` }} data-files={props.backlinks.length}>
      <VirtualList items={rows()} rowHeight={heightOf} class="bl-vlist" overscan={6} aria-label="Linked mentions">
        {(row) => (row.kind === 'file' ? <FileRow b={row.b} /> : <RefRow b={row.b} r={row.r} last={row.last} />)}
      </VirtualList>
    </div>
  );
}
