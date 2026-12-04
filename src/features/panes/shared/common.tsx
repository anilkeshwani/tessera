import { createSignal, For, onCleanup, Show, type Accessor, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { OpenOptions } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { glazeOf } from '@/features/skin/panes/folderColorState';

/** Collapses bursts of calls into one trailing call. `cancel` drops a pending call. */
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): ((...a: A) => void) & { cancel(): void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...a: A) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

/**
 * A counter that increments (debounced) whenever the index reports a change. Read it inside a
 * memo to recompute index-derived data without doing the work per event.
 */
export function useMetadataVersion(app: App, ms = 200): Accessor<number> {
  const [version, setVersion] = createSignal(0);
  const bump = debounce(() => setVersion((v) => v + 1), ms);
  const offs = [app.metadata.on('changed', bump), app.metadata.on('resolved', bump), app.metadata.on('deleted', bump)];
  onCleanup(() => {
    offs.forEach((o) => o());
    bump.cancel();
  });
  return version;
}

/** Increments (debounced) on the editor's `tessera:doc-changed` window event. */
export function useDocVersion(ms = 250): Accessor<number> {
  const [version, setVersion] = createSignal(0);
  const bump = debounce(() => setVersion((v) => v + 1), ms);
  window.addEventListener('tessera:doc-changed', bump);
  onCleanup(() => {
    window.removeEventListener('tessera:doc-changed', bump);
    bump.cancel();
  });
  return version;
}

export interface TextCache {
  read(path: string): Promise<string>;
  /** Lines of the file, split once. */
  lines(path: string): Promise<string[]>;
  invalidate(path?: string): void;
  dispose(): void;
}

/** Lazy file text cache for context lines. Entries drop when the vault reports a change to the file. */
export function createTextCache(app: App, max = 300): TextCache {
  const texts = new Map<string, Promise<string>>();
  const split = new Map<string, Promise<string[]>>();
  const drop = (p: string) => {
    texts.delete(p);
    split.delete(p);
  };
  const offs = [
    app.vault.on('modify', (e) => drop(e.path)),
    app.vault.on('delete', (e) => drop(e.path)),
    app.vault.on('rename', (_e, old) => drop(old)),
  ];
  const trim = () => {
    while (texts.size > max) {
      const first = texts.keys().next().value as string;
      drop(first);
    }
  };
  return {
    read(path) {
      let p = texts.get(path);
      if (!p) {
        p = app.vault.read(path).catch(() => '');
        texts.set(path, p);
        trim();
      }
      return p;
    },
    lines(path) {
      let p = split.get(path);
      if (!p) {
        p = this.read(path).then((t) => t.split('\n'));
        split.set(path, p);
      }
      return p;
    },
    invalidate(path) {
      if (path) drop(path);
      else {
        texts.clear();
        split.clear();
      }
    },
    dispose() {
      offs.forEach((o) => o());
      texts.clear();
      split.clear();
    },
  };
}

export function isMod(e: MouseEvent | KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey;
}

/** Where an event asks a link to open: Mod for a new tab, Mod+Alt to the right, the middle button for a new tab. */
export function openTargetOf(e: MouseEvent | KeyboardEvent | null): 'tab' | 'split-right' | undefined {
  if (!e) return undefined;
  if (isMod(e)) return e.altKey ? 'split-right' : 'tab';
  return 'button' in e && e.button === 1 ? 'tab' : undefined;
}

/** Opens a file honoring the same modifier keys as links in a note. */
export function openFileFor(app: App, path: string, e: MouseEvent | KeyboardEvent | null, opts: OpenOptions = {}): void {
  void app.workspace.openFile(path, { ...opts, target: openTargetOf(e) ?? opts.target });
}

export async function copyToClipboard(app: App, text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    app.ui.notice(what);
  } catch {
    app.ui.notice('Clipboard access was blocked', { kind: 'error' });
  }
}

/** Path shown as a bold file name with the folder in muted text. */
export function FileLabel(props: { app?: App; path: string; stripExt?: boolean }) {
  const parts = () => {
    const i = props.path.lastIndexOf('/');
    const name = props.path.slice(i + 1);
    return { dir: i < 0 ? '' : props.path.slice(0, i), name: props.stripExt === false ? name : name.replace(/\.md$/i, '') };
  };
  return (
    <span class="ps-file-label" title={props.path} data-glaze={glazeOf(props.path) || undefined}>
      <span class="ps-file-name">{props.app?.titles?.get()?.displayTitle(props.path) ?? parts().name}</span>
      <Show when={parts().dir}>
        <span class="ps-file-dir">{parts().dir}</span>
      </Show>
    </span>
  );
}

export function EmptyState(props: { icon: string; title: string; children?: JSX.Element }) {
  return (
    <div class="ps-empty">
      <Icon name={props.icon} size={28} strokeWidth={1.4} />
      <div class="ps-empty-title">{props.title}</div>
      <Show when={props.children}>
        <div class="ps-empty-text">{props.children}</div>
      </Show>
    </div>
  );
}

/** Placeholder rows with a fixed height, so a pane keeps its layout while data loads. */
export function Skeleton(props: { rows?: number }) {
  return (
    <div class="ps-skeleton" aria-hidden="true">
      <For each={Array.from({ length: props.rows ?? 4 })}>{(_, i) => <div class="ps-skeleton-row" style={{ width: `${88 - ((i() * 17) % 40)}%` }} />}</For>
    </div>
  );
}

export function PaneToolbar(props: { children: JSX.Element; class?: string }) {
  return <div class={`ps-toolbar ${props.class ?? ''}`}>{props.children}</div>;
}

export function FilterBox(props: { value: string; onInput: (v: string) => void; placeholder: string; ref?: (el: HTMLInputElement) => void }) {
  return (
    <div class="ps-filter">
      <Icon name="search" size={14} class="ps-filter-icon" />
      <input
        ref={props.ref}
        class="ps-filter-input"
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        spellcheck={false}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && props.value) {
            e.stopPropagation();
            props.onInput('');
          }
        }}
      />
      <Show when={props.value}>
        <IconButton icon="x" label="Clear filter" size={14} class="ps-filter-clear" onClick={() => props.onInput('')} />
      </Show>
    </div>
  );
}

/** A collapsible section header with a count, used by the link panes. */
export function SectionHeader(props: { title: string; count?: number | string; open: boolean; onToggle: () => void; children?: JSX.Element }) {
  return (
    <div class="ps-section-head" classList={{ 'is-open': props.open }}>
      <button type="button" class="ps-section-toggle" aria-expanded={props.open} onClick={props.onToggle}>
        <Icon name="chevron-right" size={14} class="ps-chevron" />
        <span class="ps-section-title">{props.title}</span>
        <Show when={props.count !== undefined}>
          <span class="ps-count">{props.count}</span>
        </Show>
      </button>
      {props.children}
    </div>
  );
}

/** Yields to the event loop so long async loops do not block input. */
export function nextTick(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/** Text of the active note: the live editor buffer when it is open on `path`, else the stored file. */
export async function currentText(app: App, path: string): Promise<string> {
  const ed = app.workspace.activeEditor();
  if (ed && ed.path === path) return ed.getValue();
  return app.vault.read(path);
}
