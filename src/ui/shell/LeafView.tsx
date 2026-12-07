import { createMemo, ErrorBoundary, For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { App } from '@/core/app';
import { basename, dirname, isMarkdown, stem } from '@/core/path';
import type { Leaf, ViewAction } from '../api';
import { Icon } from '../Icon';
import { IconButton } from '../primitives/controls';
import { leafMenu, wsOf } from './leafMenu';
import type { LeafImpl } from '../workspace/workspace';

/** Mounts the view for a leaf. Remounts only when the leaf shows a different file or view type. */
export function LeafView(props: { app: App; leaf: LeafImpl }) {
  const ws = wsOf(props.app);
  const def = createMemo(() => ws.viewDef(props.leaf.viewState().type) ?? ws.viewDef('unsupported'));
  return (
    <div class="ws-leaf-content" data-type={props.leaf.viewState().type} data-leaf={props.leaf.id}>
      <Show when={`${props.leaf.viewKey()}:${def()?.type ?? ''}`} keyed>
        {(_key) => (
          <ErrorBoundary
            fallback={(err, reset) => (
              <div class="ws-view-error">
                <Icon name="info" size={20} />
                <p>This view stopped working: {String((err as Error)?.message ?? err)}</p>
                <button type="button" class="btn btn-default" onClick={reset}>Reload view</button>
              </div>
            )}
          >
            <Show when={def()} fallback={<div class="ws-view-error"><p>No view is registered for "{props.leaf.viewState().type}".</p></div>}>
              {(d) => <Dynamic component={d().component} leaf={props.leaf as Leaf} />}
            </Show>
          </ErrorBoundary>
        )}
      </Show>
    </div>
  );
}

/** Header above a view: navigation, breadcrumb title with inline rename, actions and more menu. */
export function ViewHeader(props: { app: App; leaf: LeafImpl; compact?: boolean }) {
  const app = props.app;
  const ws = wsOf(app);
  const vs = () => props.leaf.viewState();
  const title = () => ws.leafTitle(props.leaf);
  const folder = () => (vs().file ? dirname(vs().file!) : '');
  const actions = createMemo<ViewAction[]>(() => {
    try {
      return ws.viewDef(vs().type)?.actions?.(props.leaf) ?? [];
    } catch {
      return [];
    }
  });
  const headerItems = createMemo(() => [...ws.headerItemList()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100)));
  let titleEl!: HTMLSpanElement;
  const fileName = (path: string) => isMarkdown(path) ? stem(path) : basename(path);

  const startRename = () => {
    const f = vs().file;
    if (!f) return;
    titleEl.textContent = fileName(f);
    titleEl.contentEditable = 'plaintext-only';
    titleEl.focus();
    const range = document.createRange();
    range.selectNodeContents(titleEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };
  const commit = async (save: boolean) => {
    if (titleEl.contentEditable !== 'plaintext-only' && titleEl.contentEditable !== 'true') return;
    titleEl.contentEditable = 'false';
    const f = vs().file;
    const name = titleEl.textContent?.trim() ?? '';
    titleEl.textContent = title();
    if (!save || !f || !name || name === fileName(f)) return;
    await renameFileTo(app, f, name);
  };

  return (
    <div class="ws-view-header">
      <Show when={!props.compact}>
        <div class="ws-view-nav">
          <IconButton icon="arrow-left" label="Back" disabled={!props.leaf.canGoBack()} onClick={() => props.leaf.goBack()} />
          <IconButton icon="arrow-right" label="Forward" disabled={!props.leaf.canGoForward()} onClick={() => props.leaf.goForward()} />
        </div>
      </Show>
      <div class="ws-view-title">
        <Show when={folder()}>
          <span class="ws-crumb-folder" onClick={() => vs().file && ws.revealInExplorer?.(vs().file!)}>
            {folder().split('/').join(' / ')}
          </span>
          <span class="ws-crumb-sep">/</span>
        </Show>
        <span
          ref={titleEl}
          class="ws-crumb-title"
          classList={{ 'is-renamable': !!vs().file }}
          onClick={startRename}
          onBlur={() => void commit(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              titleEl.blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              void commit(false);
              titleEl.blur();
            }
          }}
          spellcheck={false}
          title={vs().file ? 'Click to rename' : undefined}
        >
          {title()}
        </span>
      </div>
      <div class="ws-view-actions">
        <For each={headerItems()}>
          {(it) => (
            <ErrorBoundary fallback={null}>
              <Dynamic component={it.component} leaf={props.leaf as Leaf} />
            </ErrorBoundary>
          )}
        </For>
        <For each={actions()}>{(a) => <IconButton icon={a.icon} label={a.label} active={a.active} onClick={(e) => a.onClick(e)} />}</For>
        <IconButton icon="ellipsis" label="More options" onClick={(e) => app.ui.menu(leafMenu(app, props.leaf), menuAnchor(e))} />
      </div>
    </div>
  );
}

/** Opens a menu below the clicked button, aligned to its right edge on desktop. */
export function menuAnchor(e: MouseEvent): { x: number; y: number } {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: Math.max(8, r.right - 220), y: r.bottom + 4 };
}

/** Renames a file keeping its extension and folder; reports failures as notices. */
export async function renameFileTo(app: App, path: string, newStem: string): Promise<string | null> {
  const entry = app.vault.get(path);
  if (!entry) return null;
  const clean = newStem.replace(/[\\/:]/g, ' ').trim();
  if (!clean) return null;
  const dir = dirname(path);
  const name = entry.isFolder || !entry.ext ? clean : `${clean}.${entry.ext}`;
  const next = dir ? `${dir}/${name}` : name;
  if (next === path) return path;
  try {
    await app.files.rename(path, next);
    return next;
  } catch (err) {
    app.ui.notice(`Could not rename: ${(err as Error).message}`, { kind: 'error' });
    return null;
  }
}
