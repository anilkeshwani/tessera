import { createResource, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import { sanitizeHtml } from './sanitize';
import { Duration, FileValue, isSafeExternalUrl, LinkValue, Special, toStr, typeOf, type Value } from './engine';
import { formatNumber, type ChipColor, type ColumnType, type NumberFormat } from './viewOptions';
import { openRow, rowOpenTarget } from './rowOpen';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

export function isImagePath(p: string): boolean {
  return IMAGE_EXT.test(p);
}

function resolveTarget(app: App, target: string, from: string): string | null {
  const text = target.replace(/^!?\[\[|\]\]$/g, '').split('|')[0].split('#')[0];
  if (app.vault.get(text)) return text;
  return app.metadata.resolve(text, from);
}

/**
 * Resolves an attachment link, vault path or URL to something an <img> can load. Only an explicit
 * https URL reaches the network, which the app's image policy allows; vault files load through
 * the vault's resource URLs.
 */
export function VaultImage(props: { app: App; value: Value; sourcePath: string; class?: string; alt?: string }) {
  const [url] = createResource(
    () => props.value,
    async (v): Promise<string | null> => {
      if (v === null || v === undefined) return null;
      let target = '';
      if (v instanceof LinkValue) {
        if (v.isUrl) return /^https:/i.test(v.target) ? v.target : null;
        target = v.resolved ?? '';
      } else if (v instanceof FileValue) target = v.rec.path;
      else if (v instanceof Special) target = v.value;
      else if (typeof v === 'string') target = v;
      if (/^https:\/\//i.test(target)) return target;
      if (/^data:image\//i.test(target)) return target;
      if (!target || /^[a-z]+:/i.test(target)) return null;
      const path = resolveTarget(props.app, target, props.sourcePath);
      if (!path || !IMAGE_EXT.test(path)) return null;
      try {
        return await props.app.vault.resourceUrl(path);
      } catch {
        return null;
      }
    },
  );
  return <Show when={url()}>{(u) => <img class={props.class ?? 'bs-img'} src={u()} alt={props.alt ?? ''} loading="lazy" decoding="async" draggable={false} />}</Show>;
}

/** First local image a note embeds, from the metadata cache. Never reads the file or the network. */
export function firstEmbeddedImage(app: App, path: string): string | null {
  const embeds = app.metadata.getCache(path)?.embeds ?? [];
  for (const e of embeds) {
    const p = e.path;
    if (!p || /^[a-z]+:/i.test(p)) continue;
    const resolved = app.vault.get(p) ? p : app.metadata.resolve(p, path);
    if (resolved && IMAGE_EXT.test(resolved)) return resolved;
  }
  return null;
}

export function openPath(app: App, path: string, ev?: MouseEvent | KeyboardEvent): void {
  const mod = !!ev && (ev.metaKey || ev.ctrlKey);
  void app.workspace.openFile(path, { target: mod ? 'tab' : 'current' });
}

export function Chip(props: { label: JSX.Element; color: ChipColor; onRemove?: () => void; title?: string; class?: string }) {
  return (
    <span class={`db-chip is-${props.color} ${props.class ?? ''}`} title={props.title}>
      <span class="db-chip-text">{props.label}</span>
      <Show when={props.onRemove}>
        <button
          type="button"
          class="db-chip-x"
          aria-label="Remove"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            props.onRemove!();
          }}
        >
          <Icon name="x" size={11} strokeWidth={2.25} />
        </button>
      </Show>
    </span>
  );
}

function LinkChip(props: { link: LinkValue; app: App; sourcePath: string; rowPath?: string; peek?: (path: string) => void }) {
  const l = props.link;
  if (l.isUrl && isSafeExternalUrl(l.target)) {
    return (
      <a class="bs-link db-url external-link" href={l.target} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
        {l.toString()}
      </a>
    );
  }
  return (
    <a
      class="db-link-chip internal-link"
      classList={{ 'is-unresolved': !l.resolved }}
      href="#"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const resolved = l.resolved ?? resolveTarget(props.app, l.target, props.sourcePath);
        if (resolved === props.rowPath && props.peek) openRow(props.app, resolved!, rowOpenTarget(e), props.peek);
        else if (l.resolved) openPath(props.app, l.resolved, e);
        else void props.app.workspace.openLink(l.target + l.subpath, props.sourcePath);
      }}
    >
      <Icon name="file-text" size={12} />
      <span>{l.toString()}</span>
    </a>
  );
}

import { DateText } from '@/editor/properties/DateField';
import { fullDate } from '@/editor/properties/dateFormat';

export function formatDate(d: Date, withTime: boolean, app?: App): string {
  return fullDate(d, withTime, app?.settings.store.editor ?? { dateFormat: '', dateTimeFormat: '', relativeDates: false });
}

function displayUrl(u: string): string {
  return u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
}

export interface ValueViewProps {
  value: Value;
  app: App;
  sourcePath: string;
  rowPath?: string;
  peek?: (path: string) => void;
  /** Display type of the column, when known. Changes how strings, lists and numbers render. */
  type?: ColumnType;
  numberFormat?: NumberFormat;
  /** Chip color for select-like values. */
  color?: (value: string) => ChipColor;
}

/** Read-only rendering of one value. */
export function CellValue(props: ValueViewProps): JSX.Element {
  const inner = (): JSX.Element => {
    const val = props.value;
    const t = props.type;
    switch (typeOf(val)) {
      case 'null': return null;
      case 'boolean':
        return (
          <span class="db-check is-readonly" classList={{ 'is-on': val === true }} role="img" aria-label={val ? 'Checked' : 'Not checked'}>
            <Show when={val === true}><Icon name="check" size={12} strokeWidth={3} /></Show>
          </span>
        );
      case 'link': return <LinkChip link={val as LinkValue} app={props.app} sourcePath={props.sourcePath} rowPath={props.rowPath} peek={props.peek} />;
      case 'file': return <LinkChip link={(val as FileValue).asLink()} app={props.app} sourcePath={props.sourcePath} rowPath={props.rowPath} peek={props.peek} />;
      case 'list': {
        const items = val as Value[];
        const chipLike = t === 'multiselect' || t === 'tags' || t === 'select';
        return (
          <span class="db-chips">
            <For each={items}>
              {(item) =>
                chipLike && (typeof item === 'string' || typeof item === 'number') ? (
                  <Chip label={t === 'tags' ? String(item).replace(/^#/, '') : String(item)} color={props.color?.(String(item)) ?? 'gray'} />
                ) : typeof item === 'string' && item.startsWith('#') ? (
                  <Chip label={item.slice(1)} color={props.color?.(item) ?? 'gray'} />
                ) : (
                  <span class="db-list-item"><CellValue value={item} app={props.app} sourcePath={props.sourcePath} rowPath={props.rowPath} peek={props.peek} /></span>
                )
              }
            </For>
          </span>
        );
      }
      case 'special': {
        const s = val as Special;
        if (s.kind === 'image') return <VaultImage app={props.app} value={s} sourcePath={props.sourcePath} class="bs-img bs-inline-img" />;
        if (s.kind === 'icon') return <Icon name={s.value} size={16} />;
        return <span class="bs-html" innerHTML={sanitizeHtml(s.value)} />;
      }
      case 'duration': return <span>{toStr(val as Duration)}</span>;
      case 'date': return <span class="db-date"><DateText app={props.app} value={val} withTime={t !== 'date'} /></span>;
      case 'string': {
        const s = val as string;
        if (t === 'select' || t === 'multiselect' || t === 'tags') return s ? <Chip label={t === 'tags' ? s.replace(/^#/, '') : s} color={props.color?.(s) ?? 'gray'} /> : null;
        if (/^https?:\/\/\S+$/.test(s) && isSafeExternalUrl(s)) {
          return (
            <a class="bs-link db-url external-link" href={s} target="_blank" rel="noopener noreferrer" title={s} onClick={(e) => e.stopPropagation()}>
              {displayUrl(s)}
            </a>
          );
        }
        return <span class="db-text">{s}</span>;
      }
      case 'number': return <span class="bs-num">{formatNumber(val as number, props.numberFormat)}</span>;
      default: return <span>{toStr(val)}</span>;
    }
  };
  return <>{inner()}</>;
}

/** Display name of a row's file: the note name without ".md". */
export function fileTitle(file: FileValue): string {
  const r = file.rec;
  return r.ext === 'md' ? r.basename : r.name;
}

/** The `file.name` cell: the note's name, which opens the side peek (Cmd or Ctrl opens a new tab). */
export function FileNameCell(props: { file: FileValue; app: App; onOpen?: (path: string, e: MouseEvent) => void }) {
  const rec = () => props.file.rec;
  return (
    <a
      class="bs-link internal-link bs-filename"
      href="#"
      title={rec().path}
      tabIndex={-1}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (props.onOpen) props.onOpen(rec().path, e);
        else openPath(props.app, rec().path, e);
      }}
    >
      {fileTitle(props.file)}
    </a>
  );
}

/** A card cover value is either an image reference or a CSS hex color. */
export function coverKind(v: Value): 'color' | 'image' | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && /^#([0-9a-f]{3,8})$/i.test(v.trim())) return 'color';
  return 'image';
}
