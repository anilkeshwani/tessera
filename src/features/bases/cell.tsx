import { createResource, For, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import { Duration, FileValue, LinkValue, Special, toStr, typeOf, type Value } from './engine';

/** Strips scripts, event handlers and script URLs from HTML returned by `html()`. */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form').forEach((n) => n.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase();
      if (a.name.startsWith('on') || ((a.name === 'href' || a.name === 'src' || a.name === 'xlink:href') && /^(javascript|data:text\/html)/.test(v))) el.removeAttribute(a.name);
    }
  });
  return doc.body.innerHTML;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

/** Resolves an attachment link, vault path or external URL to something an <img> can load. */
export function VaultImage(props: { app: App; value: Value; sourcePath: string; class?: string; alt?: string }) {
  const [url] = createResource(
    () => props.value,
    async (v): Promise<string | null> => {
      if (v === null || v === undefined) return null;
      let target = '';
      if (v instanceof LinkValue) {
        if (v.isUrl) return v.target;
        target = v.resolved ?? '';
      } else if (v instanceof FileValue) target = v.rec.path;
      else if (v instanceof Special) target = v.value;
      else if (typeof v === 'string') target = v;
      if (/^(https?:|data:)/i.test(target)) return target;
      if (!target) return null;
      const path = app_resolve(props.app, target, props.sourcePath);
      if (!path || !IMAGE_EXT.test(path)) return null;
      try {
        return await props.app.vault.resourceUrl(path);
      } catch {
        return null;
      }
    },
  );
  return <Show when={url()}>{(u) => <img class={props.class ?? 'bs-img'} src={u()} alt={props.alt ?? ''} loading="lazy" draggable={false} />}</Show>;
}

function app_resolve(app: App, target: string, from: string): string | null {
  const text = target.replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0];
  if (app.vault.get(text)) return text;
  return app.metadata.resolve(text, from);
}

export function openPath(app: App, path: string, ev?: MouseEvent | KeyboardEvent): void {
  const mod = !!ev && (ev.metaKey || ev.ctrlKey);
  void app.workspace.openFile(path, { target: mod ? 'tab' : 'current' });
}

export interface CellValueProps {
  value: Value;
  app: App;
  sourcePath: string;
  /** Column id, for special handling of `file.name`. */
  columnId?: string;
}

function LinkChip(props: { link: LinkValue; app: App; sourcePath: string }) {
  const l = props.link;
  if (l.isUrl) return <a class="bs-link external-link" href={l.target} target="_blank" rel="noopener noreferrer">{l.toString()}</a>;
  return (
    <a
      class="bs-link internal-link"
      classList={{ 'is-unresolved': !l.resolved }}
      href="#"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (l.resolved) openPath(props.app, l.resolved + '', e);
        else void props.app.workspace.openLink(l.target + l.subpath, props.sourcePath);
      }}
    >
      {l.toString()}
    </a>
  );
}

/** Read-only rendering of one value. */
export function CellValue(props: CellValueProps): JSX.Element {
  const v = () => props.value;
  const inner = (): JSX.Element => {
    const val = v();
    switch (typeOf(val)) {
      case 'null': return null;
      case 'boolean': return <input type="checkbox" class="bs-check" checked={val as boolean} disabled aria-label={String(val)} />;
      case 'link': return <LinkChip link={val as LinkValue} app={props.app} sourcePath={props.sourcePath} />;
      case 'file': {
        const f = val as FileValue;
        return <LinkChip link={f.asLink()} app={props.app} sourcePath={props.sourcePath} />;
      }
      case 'list':
        return (
          <span class="bs-chips">
            <For each={val as Value[]}>
              {(item) => (
                <span class="bs-chip" classList={{ 'is-tag': typeof item === 'string' && item.startsWith('#') }}>
                  <CellValue value={item} app={props.app} sourcePath={props.sourcePath} />
                </span>
              )}
            </For>
          </span>
        );
      case 'special': {
        const s = val as Special;
        if (s.kind === 'image') return <VaultImage app={props.app} value={s} sourcePath={props.sourcePath} class="bs-img bs-inline-img" />;
        if (s.kind === 'icon') return <Icon name={s.value} size={16} />;
        return <span class="bs-html" innerHTML={sanitizeHtml(s.value)} />;
      }
      case 'duration': return <span>{toStr(val as Duration)}</span>;
      case 'string': {
        const s = val as string;
        if (/^https?:\/\/\S+$/.test(s)) return <a class="bs-link external-link" href={s} target="_blank" rel="noopener noreferrer">{s}</a>;
        return <span>{s}</span>;
      }
      case 'number': return <span class="bs-num">{String(val)}</span>;
      default: return <span>{toStr(val)}</span>;
    }
  };
  return <>{inner()}</>;
}

/** The `file.name` column: shows the note name (without ".md") as a link that opens the file. */
export function FileNameCell(props: { file: FileValue; app: App }) {
  const rec = () => props.file.rec;
  return (
    <a
      class="bs-link internal-link bs-filename"
      href="#"
      title={rec().path}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openPath(props.app, rec().path, e);
      }}
    >
      {rec().ext === 'md' ? rec().basename : rec().name}
    </a>
  );
}

/** First image-like value of a card's cover property, or a CSS color. */
export function coverKind(v: Value): 'color' | 'image' | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' && /^#([0-9a-f]{3,8})$/i.test(v.trim())) return 'color';
  return 'image';
}
