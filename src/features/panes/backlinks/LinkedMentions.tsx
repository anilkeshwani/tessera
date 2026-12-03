import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Backlink, LinkRef } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { longPress } from '@/ui/primitives/gestures';
import { copyToClipboard, FileLabel, isMod, openFileFor, type TextCache } from '../shared/common';
import { lineContext } from './mentions';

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
export function ContextLine(props: { texts: TextCache; path: string; start: number; end: number; line: number; fallback: string; more?: boolean }) {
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
    return lineContext(d.text, props.start, props.end, 90);
  });
  const near = (delta: number) => {
    const s = data()?.lines?.[props.line + delta];
    return s?.trim() ? (s.length > 140 ? `${s.slice(0, 140)}…` : s) : '';
  };
  return (
    <span class="bl-context">
      <Show when={props.more && near(-1)}>
        <span class="bl-context-near">{near(-1)}</span>
      </Show>
      <span class="bl-context-line">
        <Show when={ctx()} fallback={<mark class="bl-hit">{props.fallback}</mark>}>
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
  return r.frontmatterKey ? `${r.frontmatterKey}: ${r.original}` : r.original;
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
  return (
    <div class="bl-list">
      <For each={props.backlinks}>
        {(b) => {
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
                  <FileLabel path={b.source} />
                  <span class="ps-count">{b.refs.length}</span>
                </button>
                <button type="button" class="icon-btn bl-open" aria-label={`Open ${b.source}`} onClick={(e) => openFileFor(props.app, b.source, e)}>
                  <Icon name="external-link" size={14} />
                </button>
              </div>
              <Show when={isOpen(b.source)}>
                <div class="bl-refs">
                  <For each={b.refs}>
                    {(r) => (
                      <button
                        type="button"
                        class="bl-ref"
                        onClick={(e) => openFileFor(props.app, b.source, e, r.frontmatterKey ? {} : { state: { select: { from: r.pos.start, to: r.pos.end } } })}
                      >
                        <Show when={r.frontmatterKey} fallback={<ContextLine texts={props.texts} path={b.source} start={r.pos.start} end={r.pos.end} line={r.pos.line} fallback={r.original} more={props.more} />}>
                          <span class="bl-context"><span class="bl-context-line"><mark class="bl-hit">{refLabel(r)}</mark></span></span>
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
