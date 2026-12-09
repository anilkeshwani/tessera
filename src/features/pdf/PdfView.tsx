import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import type { ViewProps } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives';
import { mergeLineRects } from './anchor';
import { rectsForRange } from './geometry';
import { PdfController, type PendingSelection } from './controller';
import { describeError, openPdf } from './engine';
import { AnnotationsPanel, PagesPanel } from './panels';
import { COLORS, type AnnotationColor, type AnnotationType, type Rect } from './sidecar';
import { registerController } from './registry';
import { searchEnabled, setSearchEnabled } from './searchFeed';

const TYPE_LABEL: Record<AnnotationType, string> = { highlight: 'Highlight', underline: 'Underline', strike: 'Strike through', area: 'Area' };
const COLOR_LABEL: Record<AnnotationColor, string> = { yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink', purple: 'Purple', red: 'Red' };

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function PdfView(props: ViewProps & { app: App }) {
  const app = props.app;
  const file = props.leaf.viewState().file ?? '';
  const ctl = new PdfController(app, props.leaf, file);
  const [status, setStatus] = createSignal<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = createSignal('');
  const [numPages, setNumPages] = createSignal(0);
  const [left, setLeft] = createSignal<null | 'thumbs' | 'outline'>(null);
  const [right, setRight] = createSignal<null | 'annotations' | 'backlinks'>(null);
  const [findOpen, setFindOpen] = createSignal(false);
  const [pageInput, setPageInput] = createSignal('');
  const [bannerClosed, setBannerClosed] = createSignal(false);
  // The re-placement notice leaves by itself after a short read.
  createEffect(on(() => ctl.reanchored() + ctl.unplaced(), (n) => {
    if (!n) return;
    const t = setTimeout(() => setBannerClosed(true), 10_000);
    onCleanup(() => clearTimeout(t));
  }, { defer: true }));
  let root!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  let findInput: HTMLInputElement | undefined;
  let pageField: HTMLInputElement | undefined;
  let disposed = false;

  const offRegistry = registerController(app, props.leaf.id, {
    ctl,
    openFind: () => openFind(),
    toggleLeft: () => setLeft((v) => (v ? null : 'thumbs')),
    toggleRight: () => setRight((v) => (v ? null : 'annotations')),
  });

  // The app's back and forward (buttons, keys and commands) step through jumps inside the PDF
  // first, then fall through to the tab's file history.
  const leaf = props.leaf as typeof props.leaf & { canGoBack(): boolean; canGoForward(): boolean; goBack(): void; goForward(): void };
  const own = { canGoBack: leaf.canGoBack, canGoForward: leaf.canGoForward, goBack: leaf.goBack, goForward: leaf.goForward };
  leaf.canGoBack = () => ctl.canJump(-1) || own.canGoBack.call(leaf);
  leaf.canGoForward = () => ctl.canJump(1) || own.canGoForward.call(leaf);
  leaf.goBack = () => (ctl.canJump(-1) ? ctl.jump(-1) : own.goBack.call(leaf));
  leaf.goForward = () => (ctl.canJump(1) ? ctl.jump(1) : own.goForward.call(leaf));
  onCleanup(() => {
    // Removes the instance overrides so the prototype's methods show through again.
    for (const k of Object.keys(own) as (keyof typeof own)[]) delete (leaf as Partial<typeof own>)[k];
  });

  onMount(async () => {
    try {
      const bytes = await app.vault.readBinary(file);
      // PDF.js takes ownership of the buffer it is given, so it gets a copy of nothing else.
      const doc = await openPdf(bytes);
      if (disposed) return void doc.loadingTask.destroy();
      onCleanup(() => void doc.loadingTask.destroy());
      const reader = ctl.attach(doc, scroller);
      setNumPages(doc.numPages);
      const pos = ctl.remembered();
      if (typeof pos.rotation === 'number' && pos.rotation) reader.rotation = pos.rotation;
      if (pos.scroll === 'single') reader.mode = 'single';
      await reader.init();
      if (disposed) return;
      ctl.applyTone();
      if (pos.zoom === 'page' || pos.zoom === 'width' || pos.zoom === undefined || pos.zoom === null) reader.setZoom(reader.fitZoom(pos.zoom === 'page' ? 'page' : 'width'), undefined, pos.zoom === 'page' ? 'page' : 'width');
      else reader.setZoom(Number(pos.zoom));
      setStatus('ready');
      const st = (props.leaf.viewState().state ?? {}) as Record<string, unknown>;
      const target = PdfController.target(st.subpath);
      if (target && (target.page || target.annotation || target.chars || target.rect)) {
        await ctl.openTarget(target);
        props.leaf.patchState({ subpath: undefined });
      } else if (st.select && typeof st.select === 'object') {
        await ctl.openSearchSelect(st.select as { from: number; to: number });
        props.leaf.patchState({ select: undefined });
      } else if (pos.page) reader.restoreScroll(pos.page, pos.offset ?? 0);
      else reader.update();
      await ctl.store.loaded;
      ctl.startReanchor();
      void ctl.reanchorAll();
      ctl.drawAllMarks();
      void ctl.loadEmbedded();
      if (ctl.store.annotations().length && !app.workspace.isMobile() && root.clientWidth > 900) setRight('annotations');
    } catch (err) {
      setError(describeError(err).message);
      setStatus('error');
    }
  });

  // Back, forward and links into this file change the view state without remounting.
  createEffect(
    on(
      () => props.leaf.viewState().state,
      (st) => {
        if (status() !== 'ready' || !st) return;
        const target = PdfController.target(st.subpath);
        if (target && (target.page || target.annotation || target.chars || target.rect)) {
          void ctl.openTarget(target);
          props.leaf.patchState({ subpath: undefined });
        } else if (st.select && typeof st.select === 'object') {
          void ctl.openSearchSelect(st.select as { from: number; to: number });
          props.leaf.patchState({ select: undefined });
        } else if (ctl.isForeignPosition(st)) ctl.reader.restoreScroll(st.page as number, (st.offset as number) ?? 0);
      },
      { defer: true },
    ),
  );

  createEffect(on(() => [ctl.store.sidecar(), ctl.selected()], () => ctl.drawAllMarks(), { defer: true }));
  createEffect(on(ctl.page, (p) => setPageInput(String(p))));

  // Follow the theme: dark pages track a scheme change while the tone is automatic.
  const themeObs = new MutationObserver(() => ctl.applyTone());
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme-mosaic'] });
  onCleanup(() => themeObs.disconnect());

  // Cmd+F reaches this tab when no editor claims it.
  const onWindowKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !props.leaf.active()) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFind();
      return;
    }
    // Keys typed with nothing focused (after a click on a toolbar button blurred, say) still reach the reader.
    if (e.target === document.body || e.target === document.documentElement) onKeyDown(e);
  };
  window.addEventListener('keydown', onWindowKey);
  onCleanup(() => window.removeEventListener('keydown', onWindowKey));

  onCleanup(() => {
    disposed = true;
    offRegistry();
    ctl.savePosition();
    ctl.reader?.destroy();
    void ctl.dispose();
  });

  function openFind(): void {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput?.focus();
      findInput?.select();
    });
  }

  function closeFind(): void {
    setFindOpen(false);
    ctl.clearFind();
    scroller.focus({ preventScroll: true });
  }

  // Selection

  /** Offset in the page text of a DOM boundary inside a text layer. */
  function boundaryOffset(layer: HTMLElement, node: Node, offset: number, page: number, atEnd: boolean): number | null {
    const data = ctl.reader.textNow(page);
    if (!data) return null;
    const starts = data.text.starts;
    const span = (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element))?.closest<HTMLElement>('span[data-i]');
    if (span && layer.contains(span) && node.nodeType === Node.TEXT_NODE) return starts[+span.dataset.i!] + offset;
    // An element boundary: the first span at or after it.
    const probe = document.createRange();
    probe.setStart(node, offset);
    for (const s of layer.querySelectorAll<HTMLElement>('span[data-i]')) {
      if (probe.comparePoint(s, 0) >= 0) return starts[+s.dataset.i!];
    }
    return atEnd ? data.text.text.length : null;
  }

  function readSelection(): PendingSelection | null {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const startEl = (range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : (range.startContainer as Element))?.closest<HTMLElement>('.pdf-page');
    if (!startEl || !scroller.contains(startEl)) return null;
    const page = Number(startEl.dataset.page) - 1;
    const layer = startEl.querySelector<HTMLElement>('.textLayer');
    if (!layer) return null;
    const start = boundaryOffset(layer, range.startContainer, range.startOffset, page, false);
    const endInPage = startEl.contains(range.endContainer);
    const end = endInPage ? boundaryOffset(layer, range.endContainer, range.endOffset, page, true) : ctl.reader.textNow(page)?.text.text.length ?? null;
    if (start === null || end === null || end <= start) return null;
    const text = ctl.reader.textNow(page)!.text.text.slice(start, end);
    if (!text.trim()) return null;
    // Precise rectangles from the selection itself, limited to this page's lines.
    const pageBox = startEl.getBoundingClientRect();
    const rects: Rect[] = [];
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1 || r.height > pageBox.height * 0.2) continue;
      if (r.bottom < pageBox.top || r.top > pageBox.bottom) continue;
      const a = ctl.reader.toPdf(page, r.left, r.top);
      const b = ctl.reader.toPdf(page, r.right, r.bottom);
      if (a && b) rects.push([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
    }
    const data = ctl.reader.textNow(page)!;
    return { page, start, end, text, rects: rects.length ? mergeLineRects(rects) : rectsForRange(data.items, data.text, start, end) };
  }

  let selTimer: ReturnType<typeof setTimeout> | undefined;
  const onSelectionChange = () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      if (status() !== 'ready') return;
      const p = readSelection();
      ctl.setPending(p);
      if (!p) {
        if (ctl.popover()?.kind === 'selection') ctl.setPopover(null);
        return;
      }
      const range = getSelection()!.getRangeAt(0);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
      const first = rects[0] ?? last;
      ctl.setSelected(null);
      ctl.setPopover({ kind: 'selection', x: (first.left + last.right) / 2, y: last.bottom, top: first.top });
    }, 120);
  };
  document.addEventListener('selectionchange', onSelectionChange);
  onCleanup(() => {
    document.removeEventListener('selectionchange', onSelectionChange);
    clearTimeout(selTimer);
  });

  // Pointer: annotation clicks, area drawing and pinch zoom

  let drag: { page: number; el: HTMLDivElement; x0: number; y0: number; box: DOMRect; id: number } | null = null;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; zoom: number } | null = null;

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: ctl.reader.zoom };
      }
    }
    const pageEl = (e.target as Element).closest<HTMLDivElement>('.pdf-page');
    if (!pageEl || e.button !== 0) return;
    if (ctl.tool() === 'area' || e.altKey) {
      e.preventDefault();
      const box = pageEl.getBoundingClientRect();
      const el = document.createElement('div');
      el.className = 'pdf-rubber';
      pageEl.append(el);
      drag = { page: Number(pageEl.dataset.page) - 1, el, x0: e.clientX, y0: e.clientY, box, id: e.pointerId };
      scroller.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && touches.size === 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        ctl.reader.setZoom((pinch.zoom * d) / pinch.d, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      }
    }
    if (!drag || e.pointerId !== drag.id) return;
    const { box, x0, y0, el } = drag;
    const x1 = Math.max(box.left, Math.min(box.right, e.clientX));
    const y1 = Math.max(box.top, Math.min(box.bottom, e.clientY));
    Object.assign(el.style, { left: `${Math.min(x0, x1) - box.left}px`, top: `${Math.min(y0, y1) - box.top}px`, width: `${Math.abs(x1 - x0)}px`, height: `${Math.abs(y1 - y0)}px` });
  };

  const onPointerUp = (e: PointerEvent) => {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    if (drag && e.pointerId === drag.id) {
      const d = drag;
      drag = null;
      d.el.remove();
      const x1 = Math.max(d.box.left, Math.min(d.box.right, e.clientX));
      const y1 = Math.max(d.box.top, Math.min(d.box.bottom, e.clientY));
      if (Math.abs(x1 - d.x0) < 8 || Math.abs(y1 - d.y0) < 8) return;
      const a = ctl.reader.toPdf(d.page, d.x0, d.y0);
      const b = ctl.reader.toPdf(d.page, x1, y1);
      if (!a || !b) return;
      const ann = ctl.createArea(d.page, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      ctl.setTool('select');
      requestAnimationFrame(() => ctl.openAnnotationPopover(ann.id));
      return;
    }
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    const pageEl = (e.target as Element).closest<HTMLDivElement>('.pdf-page');
    if (!pageEl || (e.target as Element).closest('.pdf-link')) return;
    const hit = ctl.hitTest(Number(pageEl.dataset.page) - 1, e.clientX, e.clientY);
    if (hit) ctl.openAnnotationPopover(hit.id);
    else if (ctl.popover()) {
      ctl.setPopover(null);
      ctl.setSelected(null);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey) || status() !== 'ready') return;
    e.preventDefault();
    // Trackpad pinches arrive as small ctrl-wheel steps; a mouse wheel notch is about 100.
    const factor = Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 50 ? 0.01 : 0.002));
    ctl.reader.setZoom(ctl.reader.zoom * factor, { x: e.clientX, y: e.clientY });
    ctl.setPopover(null);
  };

  // Keyboard

  const zoomBy = (f: number) => ctl.reader.setZoom(ctl.reader.zoom * f);

  const onKeyDown = (e: KeyboardEvent) => {
    if (status() !== 'ready' || e.defaultPrevented) return;
    const mod = e.metaKey || e.ctrlKey;
    const typing = isTyping(e.target);
    const k = e.key;
    if (k === 'Escape') {
      if (ctl.popover()) ctl.setPopover(null);
      else if (ctl.tool() === 'area') ctl.setTool('select');
      else if (findOpen()) closeFind();
      else if (ctl.selected()) ctl.setSelected(null);
      else return;
      if (typing && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      scroller.focus({ preventScroll: true });
      e.preventDefault();
      return;
    }
    if (typing) return;
    if (mod && k.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) ctl.store.redo();
      else ctl.store.undo();
      return;
    }
    if (mod && k.toLowerCase() === 'y') {
      e.preventDefault();
      ctl.store.redo();
      return;
    }
    if (mod || e.altKey) return;
    const pending = ctl.pending();
    const sel = ctl.selected();
    const colorKey = /^[1-6]$/.test(k) ? COLORS[+k - 1] : null;
    if (pending) {
      const act: Record<string, () => void> = {
        h: () => ctl.createFromSelection('highlight'),
        u: () => ctl.createFromSelection('underline'),
        s: () => ctl.createFromSelection('strike'),
        n: () => {
          const a = ctl.createFromSelection('highlight');
          if (a) requestAnimationFrame(() => ctl.openAnnotationPopover(a.id));
        },
        l: () => void copyText(ctl.linkTo({ page: pending.page + 1, chars: [pending.start, pending.end] }, `p. ${pending.page + 1}`), 'Link to the selection copied'),
      };
      const fn = colorKey ? () => ctl.createFromSelection('highlight', colorKey) : act[k.toLowerCase()];
      if (fn) {
        e.preventDefault();
        fn();
        return;
      }
    } else if (sel) {
      if (colorKey) {
        ctl.store.update(sel, { color: colorKey });
        ctl.setColor(colorKey);
        e.preventDefault();
        return;
      }
      if (k === 'Delete' || k === 'Backspace') {
        ctl.store.remove(sel);
        ctl.setSelected(null);
        ctl.setPopover(null);
        e.preventDefault();
        return;
      }
      if (k === 'Enter') {
        ctl.openAnnotationPopover(sel);
        requestAnimationFrame(() => root.querySelector<HTMLTextAreaElement>('.pdf-pop-note')?.focus());
        e.preventDefault();
        return;
      }
    }
    const r = ctl.reader;
    const keys: Record<string, () => void> = {
      '=': () => zoomBy(1.15),
      '+': () => zoomBy(1.15),
      '-': () => zoomBy(1 / 1.15),
      '0': () => r.setZoom(r.fitZoom('width'), undefined, 'width'),
      a: () => ctl.setTool(ctl.tool() === 'area' ? 'select' : 'area'),
      g: () => pageField?.focus(),
      d: () => ctl.toggleTone(),
      r: () => void r.rotate(e.shiftKey ? -90 : 90),
      R: () => void r.rotate(-90),
      '[': () => setLeft((v) => (v ? null : 'thumbs')),
      ']': () => setRight((v) => (v ? null : 'annotations')),
      n: () => (r.mode === 'single' ? r.next(1) : undefined),
      p: () => (r.mode === 'single' ? r.next(-1) : undefined),
    };
    if (r.mode === 'single') {
      if (k === 'ArrowRight' || k === 'PageDown') keys[k] = () => r.next(1);
      if (k === 'ArrowLeft' || k === 'PageUp') keys[k] = () => r.next(-1);
    }
    const fn = keys[k];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  async function copyText(text: string, message: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      app.ui.notice(message);
    } catch {
      app.ui.notice('Could not copy to the clipboard.', { kind: 'error' });
    }
  }

  const zoomLabel = () => {
    ctl.zoomTick();
    const r = ctl.reader;
    if (!r) return '';
    return `${Math.round(r.zoom * 100)}%`;
  };

  const zoomMenu = (e: MouseEvent) => {
    const r = ctl.reader;
    const fitItem = (label: string, mode: 'width' | 'page') => ({ label, checked: r.fit === mode, onClick: () => r.setZoom(r.fitZoom(mode), undefined, mode) });
    app.ui.menu(
      [
        fitItem('Fit width', 'width'),
        fitItem('Fit page', 'page'),
        { type: 'separator' as const },
        ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((z) => ({ label: `${z * 100}%`, checked: !r.fit && Math.abs(r.zoom - z) < 0.005, onClick: () => r.setZoom(z) })),
        { type: 'separator' as const },
        { label: 'Continuous scroll', checked: r.mode === 'continuous', onClick: () => r.setMode('continuous') },
        { label: 'Single page', checked: r.mode === 'single', onClick: () => r.setMode('single') },
        { type: 'separator' as const },
        { label: 'Rotate clockwise', icon: 'rotate-cw', onClick: () => void r.rotate(90) },
        { label: 'Rotate counterclockwise', icon: 'rotate-ccw', onClick: () => void r.rotate(-90) },
        { type: 'separator' as const },
        { label: 'Include PDFs in vault search', checked: searchEnabled(app), onClick: () => setSearchEnabled(app, !searchEnabled(app)) },
      ],
      e,
    );
  };

  const commitPage = () => {
    const n = parseInt(pageInput(), 10);
    if (Number.isFinite(n)) ctl.navigate(Math.max(1, Math.min(numPages(), n)) - 1);
    else setPageInput(String(ctl.page()));
    scroller.focus({ preventScroll: true });
  };

  return (
    <div ref={root} class="pdf-view" classList={{ 'is-dark-pages': ctl.pagesDark(), 'is-area-tool': ctl.tool() === 'area' }} onKeyDown={onKeyDown}>
      <div class="pdf-toolbar" role="toolbar" aria-label="PDF">
        <div class="pdf-tb-group">
          <IconButton icon="panel-left" label="Pages and outline" active={!!left()} onClick={() => setLeft((v) => (v ? null : 'thumbs'))} />
          <div class="pdf-pagenum">
            <input
              ref={pageField}
              class="pdf-page-input"
              aria-label="Page number"
              inputmode="numeric"
              value={pageInput()}
              onInput={(e) => setPageInput(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPage();
                }
              }}
              onBlur={() => setPageInput(String(ctl.page()))}
              onFocus={(e) => e.currentTarget.select()}
              size={Math.max(2, String(numPages()).length)}
            />
            <span class="pdf-page-total">/ {numPages() || '–'}</span>
          </div>
        </div>
        <div class="pdf-tb-group pdf-tb-zoom">
          <IconButton icon="zoom-out" label="Zoom out" onClick={() => zoomBy(1 / 1.15)} />
          <button type="button" class="pdf-zoom-label" aria-label="Zoom and page layout" onClick={zoomMenu}>
            {zoomLabel()}
            <Icon name="chevron-down" size={12} />
          </button>
          <IconButton icon="zoom-in" label="Zoom in" onClick={() => zoomBy(1.15)} />
        </div>
        <div class="pdf-tb-group pdf-tb-tools">
          <div class="pdf-swatches" role="radiogroup" aria-label="Highlight color">
            <For each={[...COLORS]}>
              {(c, i) => (
                <button
                  type="button"
                  role="radio"
                  class={`pdf-swatch c-${c}`}
                  aria-checked={ctl.color() === c}
                  aria-label={`${COLOR_LABEL[c]} (${i() + 1})`}
                  title={`${COLOR_LABEL[c]} (${i() + 1})`}
                  onClick={() => {
                    ctl.setColor(c);
                    if (ctl.pending()) ctl.createFromSelection('highlight', c);
                  }}
                />
              )}
            </For>
          </div>
          <IconButton icon="square" label="Mark an area (A)" active={ctl.tool() === 'area'} onClick={() => ctl.setTool(ctl.tool() === 'area' ? 'select' : 'area')} />
          <span class="pdf-tb-sep" />
          <IconButton icon={ctl.pagesDark() ? 'sun' : 'moon'} label={ctl.pagesDark() ? 'Original page colors (D)' : 'Dark pages (D)'} active={ctl.pagesDark()} onClick={() => ctl.toggleTone()} />
          <IconButton icon="search" label="Find in PDF" active={findOpen()} onClick={() => (findOpen() ? closeFind() : openFind())} />
          <IconButton icon="panel-right" label="Annotations" active={!!right()} onClick={() => setRight((v) => (v ? null : 'annotations'))} />
        </div>
      </div>
      <div class="pdf-body">
        <Show when={left() && status() === 'ready'}>
          <PagesPanel ctl={ctl} tab={left()!} setTab={setLeft} />
        </Show>
        <div class="pdf-main">
          <div ref={scroller} class="pdf-scroll" tabindex="0" aria-label="PDF pages" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel} />
          <Show when={status() === 'loading'}>
            <div class="pdf-state" aria-busy="true">
              <div class="pdf-skeleton" />
            </div>
          </Show>
          <Show when={status() === 'error'}>
            <div class="pdf-state">
              <div class="pdf-error" role="alert">
                <Icon name="file-question" size={24} />
                <p>{error()}</p>
              </div>
            </div>
          </Show>
          <Show when={findOpen()}>
            <FindBar ctl={ctl} ref={(el) => (findInput = el)} onClose={closeFind} />
          </Show>
          <Show when={!bannerClosed() && (ctl.reanchored() > 0 || ctl.unplaced() > 0)}>
            <div class="pdf-banner" role="status">
              <span>
                This PDF changed since it was annotated.
                <Show when={ctl.reanchored()}>{` ${ctl.reanchored()} ${ctl.reanchored() === 1 ? 'annotation was' : 'annotations were'} placed again by their text.`}</Show>
                <Show when={ctl.unplaced()}>{` ${ctl.unplaced()} could not be found and ${ctl.unplaced() === 1 ? 'keeps its' : 'keep their'} old position.`}</Show>
              </span>
              <IconButton icon="x" label="Dismiss" onClick={() => setBannerClosed(true)} />
            </div>
          </Show>
          <Show when={ctl.popover()} keyed>
            {(p) => (p.kind === 'selection' ? <SelectionPopover ctl={ctl} at={p} root={root} copy={copyText} /> : <AnnotationPopover ctl={ctl} id={p.id!} at={p} root={root} copy={copyText} />)}
          </Show>
        </div>
        <Show when={right() && status() === 'ready'}>
          <AnnotationsPanel ctl={ctl} tab={right()!} setTab={setRight} />
        </Show>
      </div>
    </div>
  );
}

function FindBar(props: { ctl: PdfController; ref: (el: HTMLInputElement) => void; onClose: () => void }) {
  const ctl = props.ctl;
  const [q, setQ] = createSignal(ctl.findQuery);
  const [matchCase, setMatchCase] = createSignal(ctl.findCase);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void ctl.find(q(), { matchCase: matchCase() }), 90);
  };
  onCleanup(() => clearTimeout(timer));
  const count = () => {
    const n = ctl.matches().length;
    if (!q().trim()) return '';
    const searching = ctl.findProgress() < 1;
    if (!n) return searching ? 'Searching…' : 'No matches';
    return `${ctl.matchIndex() + 1} of ${n}${searching ? '+' : ''}`;
  };
  return (
    <div class="pdf-findbar" role="search">
      <Icon name="search" size={14} class="pdf-find-icon" />
      <input
        ref={props.ref}
        class="pdf-find-input"
        placeholder="Find in PDF"
        aria-label="Find in PDF"
        value={q()}
        onInput={(e) => {
          setQ(e.currentTarget.value);
          run();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g')) {
            e.preventDefault();
            ctl.stepMatch(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      />
      <span class="pdf-find-count" aria-live="polite">{count()}</span>
      <IconButton
        icon="case-sensitive"
        label="Match case"
        active={matchCase()}
        onClick={() => {
          setMatchCase(!matchCase());
          run();
        }}
      />
      <IconButton icon="chevron-up" label="Previous match (Shift+Enter)" disabled={!ctl.matches().length} onClick={() => ctl.stepMatch(-1)} />
      <IconButton icon="chevron-down" label="Next match (Enter)" disabled={!ctl.matches().length} onClick={() => ctl.stepMatch(1)} />
      <IconButton icon="x" label="Close" onClick={props.onClose} />
    </div>
  );
}

/** Places a popover below its anchor, or above when there is no room, inside the view. */
function placeAt(root: HTMLElement, at: { x: number; y: number; top: number }, el: HTMLElement): JSX.CSSProperties {
  // Positioned inside the pages area, so measure against that box and keep clear of the side panels.
  const box = ((el.offsetParent as HTMLElement | null) ?? root).getBoundingClientRect();
  const w = el.offsetWidth || 280;
  const h = el.offsetHeight || 44;
  let left = at.x - box.left - w / 2;
  left = Math.max(8, Math.min(box.width - w - 8, left));
  // Above the passage when it fits, so the lines being read stay in view; below it otherwise. Placed
  // above, it is held by its bottom edge, so a note that grows extends away from the text.
  const above = at.top - box.top - 8;
  const below = box.bottom - at.y - 8;
  if (above >= h || above >= below) return { left: `${left}px`, bottom: `${Math.max(8, box.height - above)}px` };
  return { left: `${left}px`, top: `${at.y - box.top + 8}px` };
}

function usePlacement(root: HTMLElement, at: () => { x: number; y: number; top: number }) {
  const [style, setStyle] = createSignal<JSX.CSSProperties>({ left: '-9999px', top: '0' });
  let el!: HTMLDivElement;
  onMount(() => setStyle(placeAt(root, at(), el)));
  return { ref: (e: HTMLDivElement) => (el = e), style };
}

function SelectionPopover(props: { ctl: PdfController; at: { x: number; y: number; top: number }; root: HTMLElement; copy: (t: string, m: string) => Promise<void> }) {
  const ctl = props.ctl;
  const place = usePlacement(props.root, () => props.at);
  const p = () => ctl.pending();
  return (
    <div ref={place.ref} class="pdf-popover pdf-sel-pop" style={place.style()} role="toolbar" aria-label="Annotate selection" onPointerDown={(e) => e.preventDefault()}>
      <div class="pdf-pop-swatches">
        <For each={[...COLORS]}>
          {(c, i) => <button type="button" class={`pdf-swatch c-${c}`} aria-label={`Highlight ${COLOR_LABEL[c].toLowerCase()} (${i() + 1})`} title={`Highlight ${COLOR_LABEL[c].toLowerCase()} (${i() + 1})`} onClick={() => ctl.createFromSelection('highlight', c)} />}
        </For>
      </div>
      <span class="pdf-pop-sep" />
      <IconButton icon="underline" label="Underline (U)" onClick={() => ctl.createFromSelection('underline')} />
      <IconButton icon="strikethrough" label="Strike through (S)" onClick={() => ctl.createFromSelection('strike')} />
      <IconButton
        icon="message-square"
        label="Highlight with a note (N)"
        onClick={() => {
          const a = ctl.createFromSelection('highlight');
          if (a) requestAnimationFrame(() => ctl.openAnnotationPopover(a.id));
        }}
      />
      <span class="pdf-pop-sep" />
      <IconButton
        icon="link"
        label="Copy link to selection (L)"
        onClick={() => {
          const s = p();
          if (s) void props.copy(ctl.linkTo({ page: s.page + 1, chars: [s.start, s.end] }, `p. ${s.page + 1}`), 'Link to the selection copied');
        }}
      />
    </div>
  );
}

function AnnotationPopover(props: { ctl: PdfController; id: string; at: { x: number; y: number; top: number }; root: HTMLElement; copy: (t: string, m: string) => Promise<void> }) {
  const ctl = props.ctl;
  const place = usePlacement(props.root, () => props.at);
  const a = () => ctl.store.get(props.id);
  let note: HTMLTextAreaElement | undefined;
  const [draft, setDraft] = createSignal(a()?.note ?? '');
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveNote = () => {
    clearTimeout(saveTimer);
    if (a() && draft() !== a()!.note) ctl.store.update(props.id, { note: draft() });
  };
  onCleanup(saveNote);
  const grow = () => {
    if (!note) return;
    note.style.height = 'auto';
    note.style.height = `${Math.min(220, note.scrollHeight)}px`;
  };
  onMount(grow);
  return (
    <Show when={a()}>
      {(ann) => (
        <div ref={place.ref} class="pdf-popover pdf-ann-pop" style={place.style()} role="dialog" aria-label={`${TYPE_LABEL[ann().type]} on page ${ann().page}`}>
          <div class="pdf-pop-row">
            <div class="pdf-pop-swatches" role="radiogroup" aria-label="Color">
              <For each={[...COLORS]}>
                {(c, i) => (
                  <button
                    type="button"
                    role="radio"
                    class={`pdf-swatch c-${c}`}
                    aria-checked={ann().color === c}
                    aria-label={`${COLOR_LABEL[c]} (${i() + 1})`}
                    title={`${COLOR_LABEL[c]} (${i() + 1})`}
                    onClick={() => {
                      ctl.store.update(props.id, { color: c });
                      ctl.setColor(c);
                    }}
                  />
                )}
              </For>
            </div>
            <Show when={ann().type !== 'area'}>
              <span class="pdf-pop-sep" />
              <div class="pdf-pop-types" role="radiogroup" aria-label="Style">
                <For each={['highlight', 'underline', 'strike'] as AnnotationType[]}>
                  {(t) => <IconButton icon={t === 'highlight' ? 'highlighter' : t === 'underline' ? 'underline' : 'strikethrough'} label={TYPE_LABEL[t]} active={ann().type === t} onClick={() => ctl.store.update(props.id, { type: t })} />}
                </For>
              </div>
            </Show>
            <span class="pdf-pop-spacer" />
            <IconButton icon="link" label="Copy link to annotation" onClick={() => void props.copy(ctl.linkTo({ page: ann().page, annotation: ann().id }, `p. ${ann().page}`), 'Link to the annotation copied')} />
            <IconButton
              icon="trash-2"
              label="Delete (Delete)"
              onClick={() => {
                ctl.store.remove(props.id);
                ctl.setSelected(null);
                ctl.setPopover(null);
              }}
            />
          </div>
          <textarea
            ref={note}
            class="pdf-pop-note"
            placeholder="Add a note"
            aria-label="Note"
            rows={1}
            value={draft()}
            onInput={(e) => {
              setDraft(e.currentTarget.value);
              grow();
              clearTimeout(saveTimer);
              saveTimer = setTimeout(saveNote, 500);
            }}
            onBlur={saveNote}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                saveNote();
                ctl.setPopover(null);
              }
            }}
          />
        </div>
      )}
    </Show>
  );
}
