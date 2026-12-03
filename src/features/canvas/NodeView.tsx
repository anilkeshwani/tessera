import { createEffect, createMemo, createResource, createSignal, on, onCleanup, Show, untrack, type Accessor } from 'solid-js';
import { Icon } from '@/ui/Icon';
import { basename } from '@/core/path';
import type { CanvasContext } from './context';
import { mediaKind, type CanvasController } from './controller';
import { colorCss, extractSubpath, safeHttpUrl, SIDES, type CanvasNode } from './model';
import { renderInto } from './markdown';

export interface NodeHooks {
  openFile(path: string, subpath: string | undefined, newTab: boolean): void;
  /** Returns focus to the canvas root after inline editing. */
  focusRoot(): void;
}

const RESIZE_DIRS = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'] as const;

/** One card or group. Mounted by id so a moved node keeps its DOM, editor and media elements. */
export function NodeView(props: { c: CanvasController; ctx: CanvasContext; id: string; lite: Accessor<boolean>; hooks: NodeHooks }) {
  const c = props.c;
  const node = createMemo(() => c.byId().get(props.id));
  const selected = createMemo(() => c.selection().has(props.id));
  const single = createMemo(() => selected() && c.selection().size === 1);
  const editing = createMemo(() => c.editing() === props.id);
  return (
    <Show when={node()}>
      {(n) => {
        const type = createMemo(() => n().type);
        const color = createMemo(() => colorCss(n().color as string | undefined));
        return (
          <div
            class={`cv-node cv-node-${type()}`}
            data-node-id={props.id}
            classList={{ 'is-selected': selected(), 'is-editing': editing(), 'has-color': !!color(), 'is-lite': props.lite() }}
            style={{
              transform: `translate(${n().x}px, ${n().y}px)`,
              width: `${n().width}px`,
              height: `${n().height}px`,
              '--cv-c': color() ?? undefined,
            }}
          >
            {type() === 'group' ? (
              <GroupBody c={c} ctx={props.ctx} node={n} hooks={props.hooks} />
            ) : (
              <div class="cv-card">
                <Show when={!props.lite()} fallback={<LiteBody node={n} />}>
                  {type() === 'text' ? (
                    <TextBody c={c} ctx={props.ctx} node={n} editing={editing} hooks={props.hooks} />
                  ) : type() === 'file' ? (
                    <FileBody c={c} ctx={props.ctx} node={n} hooks={props.hooks} />
                  ) : type() === 'link' ? (
                    <LinkBody node={n} selected={selected} />
                  ) : (
                    <div class="cv-unknown">
                      <Icon name="shapes" size={18} />
                      <span>Unsupported card type "{type()}"</span>
                    </div>
                  )}
                </Show>
              </div>
            )}
            <Show when={!props.lite() && !editing()}>
              {SIDES.map((s) => (
                <div class={`cv-connect cv-connect-${s}`} data-connect={s}>
                  <span />
                </div>
              ))}
            </Show>
            <Show when={single() && !props.lite()}>
              {RESIZE_DIRS.map((d) => (
                <div class={`cv-resize cv-resize-${d}`} data-resize={d} />
              ))}
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

function LiteBody(props: { node: Accessor<CanvasNode> }) {
  const label = createMemo(() => {
    const n = props.node();
    if (n.type === 'text') return (String(n.text ?? '').split('\n').find((l) => l.trim()) ?? '').replace(/^\s*(#+|[-*+]|\d+[.)]|>)\s*/, '').replace(/[*_~`=]{1,3}/g, '').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2');
    if (n.type === 'file') return basename(String(n.file)).replace(/\.md$/, '');
    if (n.type === 'link') return String(n.url).replace(/^https?:\/\//, '');
    return '';
  });
  return <div class="cv-lite">{label()}</div>;
}

function MarkdownBlock(props: { ctx: CanvasContext; text: Accessor<string>; sourcePath: string; class?: string }) {
  let el!: HTMLDivElement;
  let cleanup: (() => void) | undefined;
  let token = 0;
  createEffect(
    on(props.text, (text) => {
      const mine = ++token;
      void renderInto(props.ctx.app, props.ctx.loadMarkdown, text, props.sourcePath, el).then((done) => {
        if (mine !== token) return done();
        cleanup?.();
        cleanup = done;
      });
    }),
  );
  onCleanup(() => {
    token++;
    cleanup?.();
  });
  return <div ref={el} class={`cv-md markdown-rendered ${props.class ?? ''}`} />;
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+\[[ xX]\])?\s+/;

/** Inline editor keys: Tab indents, Enter continues lists, Escape or Mod+Enter finishes. */
function textareaKeys(e: KeyboardEvent, ta: HTMLTextAreaElement, done: () => void, commit: (v: string) => void): void {
  e.stopPropagation();
  if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    done();
    return;
  }
  const { selectionStart: s, selectionEnd: t, value } = ta;
  const lineStart = value.lastIndexOf('\n', s - 1) + 1;
  if (e.key === 'Tab') {
    e.preventDefault();
    if (e.shiftKey) {
      const line = value.slice(lineStart);
      const strip = line.startsWith('\t') ? 1 : line.match(/^ {1,4}/)?.[0].length ?? 0;
      if (!strip) return;
      ta.setRangeText('', lineStart, lineStart + strip, 'preserve');
    } else if (s === t) ta.setRangeText('\t', s, t, 'end');
    else ta.setRangeText('\t', lineStart, lineStart, 'preserve');
    commit(ta.value);
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && s === t) {
    const line = value.slice(lineStart, s);
    const m = LIST_RE.exec(line);
    if (!m) return;
    e.preventDefault();
    if (line.trim() === m[0].trim()) {
      ta.setRangeText('', lineStart, s, 'end');
    } else {
      let marker = m[2];
      const num = /^(\d+)([.)])$/.exec(marker);
      if (num) marker = `${Number(num[1]) + 1}${num[2]}`;
      ta.setRangeText(`\n${m[1]}${marker}${m[3] ? ' [ ]' : ''} `, s, t, 'end');
    }
    commit(ta.value);
  }
}

function TextBody(props: { c: CanvasController; ctx: CanvasContext; node: Accessor<CanvasNode>; editing: Accessor<boolean>; hooks: NodeHooks }) {
  const text = createMemo(() => String(props.node().text ?? ''));
  const id = untrack(() => props.node().id);
  const commit = (v: string) => props.c.updateNode(id, { text: v }, `text:${id}`);
  const done = () => {
    props.c.history.seal();
    props.c.setEditing(null);
    props.hooks.focusRoot();
  };
  return (
    <Show
      when={props.editing()}
      fallback={
        <div class="cv-scroll">
          <Show when={text().trim()} fallback={<div class="cv-placeholder">Empty card</div>}>
            <MarkdownBlock ctx={props.ctx} text={text} sourcePath={props.c.path} />
          </Show>
        </div>
      }
    >
      <textarea
        class="cv-textarea"
        value={untrack(text)}
        spellcheck={props.ctx.app.settings.store.editor.spellcheck}
        placeholder="Write Markdown"
        ref={(el) =>
          queueMicrotask(() => {
            el.focus({ preventScroll: true });
            el.setSelectionRange(el.value.length, el.value.length);
          })
        }
        onInput={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => textareaKeys(e, e.currentTarget, done, commit)}
        onBlur={() => props.c.editing() === id && props.c.setEditing(null)}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      />
    </Show>
  );
}

function FileBody(props: { c: CanvasController; ctx: CanvasContext; node: Accessor<CanvasNode>; hooks: NodeHooks }) {
  const app = props.ctx.app;
  const file = createMemo(() => String(props.node().file ?? ''));
  const subpath = createMemo(() => (typeof props.node().subpath === 'string' ? (props.node().subpath as string) : undefined));
  const kind = createMemo(() => mediaKind(file()));
  const version = createMemo(() => props.c.fileVersion().get(file()) ?? 0);
  const exists = createMemo(() => (version(), app.vault.exists(file())));
  const title = createMemo(() => {
    const name = basename(file());
    return (kind() === 'markdown' ? name.replace(/\.(md|markdown)$/i, '') : name) + (subpath() ? ` ${subpath()}` : '');
  });
  const open = (e: MouseEvent) => {
    e.stopPropagation();
    props.hooks.openFile(file(), subpath(), e.metaKey || e.ctrlKey);
  };
  const header = (
    <div class="cv-file-header">
      <Icon name={kind() === 'markdown' ? 'file-text' : kind() === 'image' ? 'image' : kind() === 'canvas' ? 'layout-dashboard' : 'file'} size={14} />
      <span class="cv-file-name">{title()}</span>
      <button type="button" class="cv-file-open" data-cv-ui aria-label="Open file" onClick={open} onPointerDown={(e) => e.stopPropagation()}>
        <Icon name="external-link" size={13} />
      </button>
    </div>
  );
  return (
    <Show
      when={exists()}
      fallback={
        <div class="cv-missing">
          {header}
          <div class="cv-missing-body">
            <Icon name="file-question" size={22} />
            <span>"{file()}" is not in this vault.</span>
          </div>
        </div>
      }
    >
      {kind() === 'markdown' ? (
        <NoteBody ctx={props.ctx} c={props.c} file={file} subpath={subpath} version={version} header={header} />
      ) : /\.base$/i.test(file()) ? (
        <BaseBody ctx={props.ctx} c={props.c} file={file} subpath={subpath} header={header} />
      ) : kind() === 'image' || kind() === 'audio' || kind() === 'video' || kind() === 'pdf' ? (
        <MediaBody ctx={props.ctx} file={file} kind={kind} version={version} header={header} />
      ) : (
        <div class="cv-other">
          {header}
          <div class="cv-missing-body">
            <Icon name={kind() === 'canvas' ? 'layout-dashboard' : 'file'} size={22} />
            <span>{basename(file())}</span>
          </div>
        </div>
      )}
    </Show>
  );
}

function NoteBody(props: {
  ctx: CanvasContext; c: CanvasController; file: Accessor<string>; subpath: Accessor<string | undefined>; version: Accessor<number>; header: unknown;
}) {
  const [text] = createResource(
    () => [props.file(), props.version()] as const,
    async ([f]) => {
      try {
        return await props.ctx.app.vault.read(f);
      } catch {
        return '';
      }
    },
  );
  const section = createMemo(() => extractSubpath(text() ?? '', props.subpath()));
  return (
    <div class="cv-note">
      {props.header as Element}
      <div class="cv-scroll">
        <Show when={text.state === 'ready'} fallback={<div class="cv-placeholder">Loading</div>}>
          <MarkdownBlock ctx={props.ctx} text={section} sourcePath={props.file()} />
        </Show>
      </div>
    </div>
  );
}

function BaseBody(props: { ctx: CanvasContext; c: CanvasController; file: Accessor<string>; subpath: Accessor<string | undefined>; header: unknown }) {
  let host!: HTMLDivElement;
  createEffect(
    on([props.file, props.subpath], ([file, subpath]) => {
      let dispose: (() => void) | null = null;
      let gone = false;
      onCleanup(() => {
        gone = true;
        dispose?.();
      });
      void import('@/features/bases').then(({ renderBaseEmbed }) => {
        if (gone) return;
        const view = (subpath ?? '').replace(/^#/, '').trim();
        dispose = renderBaseEmbed(props.ctx.app, host, { path: file, view: view || undefined, sourcePath: props.c.path });
      });
    }),
  );
  return (
    <div class="cv-note cv-base">
      {props.header as Element}
      <div class="cv-scroll">
        <div ref={host} />
      </div>
    </div>
  );
}

function MediaBody(props: { ctx: CanvasContext; file: Accessor<string>; kind: Accessor<string>; version: Accessor<number>; header: unknown }) {
  const [url] = createResource(
    () => [props.file(), props.version()] as const,
    async ([f]) => {
      try {
        return await props.ctx.app.vault.resourceUrl(f);
      } catch {
        return '';
      }
    },
  );
  return (
    <div class={`cv-media cv-media-${props.kind()}`}>
      <Show when={props.kind() !== 'image'}>{props.header as Element}</Show>
      <Show when={url()}>
        {(u) =>
          props.kind() === 'image' ? (
            <img src={u()} alt={basename(props.file())} draggable={false} decoding="async" loading="lazy" />
          ) : props.kind() === 'audio' ? (
            <audio src={u()} controls preload="metadata" />
          ) : props.kind() === 'video' ? (
            <video src={u()} controls preload="metadata" />
          ) : (
            <iframe src={u()} title={basename(props.file())} />
          )
        }
      </Show>
    </div>
  );
}

function LinkBody(props: { node: Accessor<CanvasNode>; selected: Accessor<boolean> }) {
  const raw = createMemo(() => String(props.node().url ?? ''));
  const safe = createMemo(() => safeHttpUrl(props.node().url));
  const host = createMemo(() => {
    const s = safe();
    return s ? new URL(s).host : raw();
  });
  const [active, setActive] = createSignal(false);
  createEffect(() => {
    if (!props.selected()) setActive(false);
  });
  return (
    <div class="cv-link">
      <div class="cv-file-header">
        <Icon name="globe" size={14} />
        <span class="cv-file-name">{host()}</span>
        <Show when={safe()}>
          {(u) => (
            <a class="cv-file-open" data-cv-ui href={u()} target="_blank" rel="noopener noreferrer" aria-label="Open in browser" onPointerDown={(e) => e.stopPropagation()}>
              <Icon name="external-link" size={13} />
            </a>
          )}
        </Show>
      </div>
      <div class="cv-link-frame">
        <Show when={safe()} fallback={<div class="cv-placeholder cv-unsafe-url">Only http and https pages can be shown: {raw()}</div>}>
          {(u) => <iframe src={u()} title={host()} sandbox="allow-scripts allow-same-origin allow-popups allow-forms" referrerpolicy="no-referrer" loading="lazy" />}
        </Show>
        <Show when={safe() && !active()}>
          <div class="cv-link-overlay" classList={{ 'is-armed': props.selected() }} onClick={() => props.selected() && setActive(true)}>
            <Show when={props.selected()}>
              <span class="cv-link-hint">Click to interact</span>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

function GroupBody(props: { c: CanvasController; ctx: CanvasContext; node: Accessor<CanvasNode>; hooks: NodeHooks }) {
  const id = untrack(() => props.node().id);
  const label = createMemo(() => (typeof props.node().label === 'string' ? (props.node().label as string) : ''));
  const editing = createMemo(() => props.c.editing() === `label:${id}`);
  const bg = createMemo(() => (typeof props.node().background === 'string' ? (props.node().background as string) : ''));
  const [bgUrl] = createResource(bg, async (p) => {
    try {
      return p ? await props.ctx.app.vault.resourceUrl(p) : '';
    } catch {
      return '';
    }
  });
  const bgStyle = createMemo(() => {
    const u = bgUrl();
    if (!u) return undefined;
    const s = props.node().backgroundStyle;
    return {
      'background-image': `url("${u}")`,
      'background-size': s === 'ratio' ? 'contain' : s === 'repeat' ? 'auto' : 'cover',
      'background-repeat': s === 'repeat' ? 'repeat' : 'no-repeat',
      'background-position': 'center',
    };
  });
  const finish = (value: string | null) => {
    if (value !== null) props.c.updateNode(id, { label: value || undefined });
    props.c.setEditing(null);
    props.hooks.focusRoot();
  };
  return (
    <>
      <div class="cv-group-fill" style={bgStyle()} />
      <div class="cv-group-label" data-group-label={id} classList={{ 'is-empty': !label() }}>
        <Show when={editing()} fallback={<span>{label() || 'Group'}</span>}>
          <input
            class="cv-group-input"
            value={label()}
            ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') finish(e.currentTarget.value.trim());
              if (e.key === 'Escape') finish(null);
            }}
            onBlur={(e) => editing() && finish(e.currentTarget.value.trim())}
          />
        </Show>
      </div>
    </>
  );
}
