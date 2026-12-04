import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from '@codemirror/view';
import type { App } from '@/core/app';
import { registerEditorExtension } from '@/editor/extensionSlot';
import { currentTicks, headingAt, scanHeadings, tickPositions, visibleTicks, type HeadingMark } from './rulerModel';
import './rulers.css';

const HEADINGS_DEBOUNCE_MS = 250;
interface Measured {
  viewTop: number;
  viewHeight: number;
  details: {
    scaleLeft: number;
    scaleTop: number;
    scaleWidth: number;
    charW: number;
    cursorX: number | null;
    ruler: { ticks: number[] } | null;
    shown: Set<number> | null;
    current: number;
    here: number;
  } | null;
}

/**
 * rulers: on. A character scale above the note that marks the caret's column, and a heading ruler at
 * the right edge with a tick per heading (longer for higher levels, thinned when crowded), the caret's
 * heading in the signal color and the visible part of the note.
 * The caret mark moves in a measure pass on selection changes; ticks are rebuilt after typing pauses.
 */
export class Rulers implements PluginValue {
  private scale: HTMLElement;
  private mark: HTMLElement;
  private ruler: HTMLElement;
  private viewBox: HTMLElement;
  private here: HTMLElement;
  private headings: HeadingMark[];
  private tickEls: HTMLButtonElement[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private headingsStale = false;
  private destroyed = false;
  private rulerStale = true;
  private detailsStale = true;
  private contentHeight = -1;
  private activeTick = 0;
  private tickYs: number[] = [];
  private baseTicks: number[] = [];
  private shownTicks = new Set<number>();
  private currentTick = -1;
  /** Padding of the text column, read again only when the editor's geometry changes. */
  private geo: { pad: number; padTop: number; rulerH: number } | null = null;
  private req = { key: this, read: () => this.read(), write: (m: Measured) => this.write(m) };

  constructor(private view: EditorView) {
    this.headings = scanHeadings(view.state.doc.iterLines());
    this.scale = document.createElement('div');
    this.scale.className = 'skin-col-scale';
    this.scale.setAttribute('aria-hidden', 'true');
    this.mark = this.scale.appendChild(document.createElement('i'));
    this.mark.className = 'skin-col-scale-mark';
    view.scrollDOM.appendChild(this.scale);

    this.ruler = document.createElement('div');
    this.ruler.className = 'skin-heading-ruler';
    this.ruler.setAttribute('role', 'toolbar');
    this.ruler.setAttribute('aria-label', 'Heading ruler');
    this.ruler.setAttribute('aria-orientation', 'vertical');
    this.viewBox = this.ruler.appendChild(document.createElement('div'));
    this.viewBox.className = 'skin-heading-ruler-view';
    this.here = this.ruler.appendChild(document.createElement('span'));
    this.here.className = 'skin-heading-ruler-here';
    view.dom.appendChild(this.ruler);
    this.ruler.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('.skin-heading-tick');
      if (!b) return;
      this.setActiveTick(this.tickEls.indexOf(b as HTMLButtonElement));
      this.activateTick();
      // A click hands the caret to the editor; keys stay on the ruler so arrows keep moving between ticks.
      this.view.focus();
    });
    this.ruler.addEventListener('focusin', (e) => {
      const index = this.tickEls.indexOf(e.target as HTMLButtonElement);
      if (index >= 0) this.setActiveTick(index);
    });
    this.ruler.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.buildTicks();
    view.requestMeasure(this.req);
  }

  update(u: ViewUpdate): void {
    if (this.destroyed) return;
    if (u.docChanged) this.headingsStale = true;
    if (u.docChanged || u.geometryChanged) this.scheduleTicks();
    if (u.geometryChanged) {
      this.geo = null;
    }
    if (u.selectionSet || u.geometryChanged) this.detailsStale = true;
    if (u.selectionSet || u.geometryChanged || u.viewportChanged) this.view.requestMeasure(this.req);
  }

  private scheduleTicks(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.destroyed) return;
      if (this.headingsStale) {
        this.headingsStale = false;
        this.headings = scanHeadings(this.view.state.doc.iterLines());
        this.buildTicks();
      }
      this.rulerStale = true;
      this.view.requestMeasure(this.req);
    }, HEADINGS_DEBOUNCE_MS);
  }

  private buildTicks(): void {
    const hs = this.headings;
    const hadFocus = this.ruler.contains(this.ruler.ownerDocument.activeElement);
    while (this.tickEls.length > hs.length) this.tickEls.pop()!.remove();
    while (this.tickEls.length < hs.length) {
      const b = this.ruler.appendChild(document.createElement('button'));
      b.type = 'button';
      b.className = 'skin-heading-tick';
      this.tickEls.push(b);
    }
    this.currentTick = -1;
    hs.forEach((h, i) => {
      const b = this.tickEls[i];
      b.dataset.from = String(h.from);
      b.dataset.level = String(Math.min(h.level, 3));
      b.removeAttribute('data-current');
      b.setAttribute('aria-label', h.text || `Heading ${i + 1}`);
      b.title = h.text;
      b.tabIndex = -1;
    });
    this.setActiveTick(Math.min(this.activeTick, Math.max(0, hs.length - 1)));
    this.ruler.tabIndex = hs.length ? -1 : 0;
    if (hadFocus) (this.tickEls[this.activeTick] ?? this.ruler).focus({ preventScroll: true });
  }

  private setActiveTick(index: number): void {
    if (this.tickEls[this.activeTick]) this.tickEls[this.activeTick].tabIndex = -1;
    this.activeTick = index;
    if (this.tickEls[index]) this.tickEls[index].tabIndex = 0;
  }

  private activateTick(): void {
    const from = this.headings[this.activeTick]?.from;
    if (from !== undefined && from <= this.view.state.doc.length) {
      this.view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 24 }) });
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey || !this.tickEls.length) return;
    let next = this.activeTick;
    switch (e.key) {
      case 'ArrowUp': next = Math.max(0, next - 1); break;
      case 'ArrowDown': next = Math.min(this.tickEls.length - 1, next + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = this.tickEls.length - 1; break;
      case 'Enter': case ' ': this.activateTick(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.setActiveTick(next);
    this.tickEls[next].focus({ preventScroll: true });
  }

  private read(): Measured {
    if (this.destroyed) return { viewTop: 0, viewHeight: 0, details: null };
    const view = this.view;
    const scroller = view.scrollDOM.getBoundingClientRect();
    const total = Math.max(view.contentHeight, 1);
    if (this.contentHeight !== total) {
      this.contentHeight = total;
      if (!this.rulerStale) this.scheduleTicks();
    }
    const h = this.geo?.rulerH ?? this.ruler.clientHeight;
    const top = scroller.top - view.documentTop;
    const measured: Measured = {
      viewTop: Math.max(0, (top / total) * h),
      viewHeight: Math.max(4, (scroller.height / total) * h),
      details: null,
    };
    if (!this.rulerStale && !this.detailsStale) return measured;
    this.detailsStale = false;
    const content = view.contentDOM.getBoundingClientRect();
    const geo = (this.geo ??= (() => {
      const line = view.contentDOM.querySelector<HTMLElement>('.cm-line');
      return {
        pad: line ? line.getBoundingClientRect().left - content.left + (parseFloat(getComputedStyle(line).paddingLeft) || 0) : 0,
        padTop: parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 0,
        rulerH: this.ruler.clientHeight,
      };
    })());
    const pad = geo.pad;
    const textLeft = content.left + pad;
    const textWidth = content.width - pad * 2;
    const head = view.state.selection.main.head;
    const c = view.hasFocus || view.state.selection.main.empty ? view.coordsAtPos(head) : null;
    const m: NonNullable<Measured['details']> = {
      scaleLeft: textLeft - scroller.left + view.scrollDOM.scrollLeft,
      scaleTop: view.documentTop - scroller.top + view.scrollDOM.scrollTop - geo.padTop,
      scaleWidth: textWidth,
      charW: view.defaultCharacterWidth,
      cursorX: c ? c.left - textLeft : null,
      ruler: null,
      shown: null,
      current: headingAt(this.headings, head),
      here: (view.lineBlockAt(head).top / Math.max(view.contentHeight, 1)) * geo.rulerH,
    };
    if (this.rulerStale && this.timer === undefined) {
      this.rulerStale = false;
      const h = geo.rulerH;
      const tops = this.headings.map((x) => view.lineBlockAt(Math.min(x.from, view.state.doc.length)).top);
      this.tickYs = tickPositions(tops, total, h);
      this.baseTicks = visibleTicks(this.headings.map((x) => x.level), this.tickYs, h).flatMap((shown, i) => shown ? [i] : []);
      m.ruler = { ticks: this.tickYs };
    }
    if (m.ruler || m.current !== this.currentTick) m.shown = currentTicks(this.baseTicks, this.tickYs, geo.rulerH, m.current);
    measured.details = m;
    return measured;
  }

  private write(measured: Measured): void {
    if (this.destroyed) return;
    this.viewBox.style.transform = `translateY(${measured.viewTop}px)`;
    this.viewBox.style.height = `${measured.viewHeight}px`;
    const m = measured.details;
    if (!m) return;
    const s = this.scale.style;
    s.transform = `translate(${m.scaleLeft}px, ${m.scaleTop}px)`;
    s.width = `${m.scaleWidth}px`;
    s.setProperty('--skin-char-w', `${m.charW}px`);
    this.mark.hidden = m.cursorX === null || m.cursorX < 0 || m.cursorX > m.scaleWidth;
    if (m.cursorX !== null) this.mark.style.transform = `translateX(${Math.round(m.cursorX)}px)`;
    this.here.style.transform = `translateY(${m.here}px)`;
    if (m.ruler) m.ruler.ticks.forEach((y, i) => {
      const el = this.tickEls[i];
      if (!el) return;
      el.style.transform = `translateY(${y}px)`;
      el.toggleAttribute('data-quiet', !m.shown!.has(i));
    });
    if (m.current !== this.currentTick) {
      this.tickEls[this.currentTick]?.removeAttribute('data-current');
      this.currentTick = m.current;
      this.tickEls[m.current]?.setAttribute('data-current', '');
    }
    if (m.shown) {
      if (!m.ruler) {
        for (const i of this.shownTicks) if (!m.shown.has(i)) this.tickEls[i]?.toggleAttribute('data-quiet', true);
        for (const i of m.shown) if (!this.shownTicks.has(i)) this.tickEls[i]?.toggleAttribute('data-quiet', false);
      }
      this.shownTicks = m.shown;
    }
  }

  onScroll(): void {
    this.view.requestMeasure(this.req);
  }

  destroy(): void {
    this.destroyed = true;
    clearTimeout(this.timer);
    this.scale.remove();
    this.ruler.remove();
  }
}

const rulers = [
  ViewPlugin.fromClass(Rulers, { eventHandlers: { scroll(this: Rulers) { this.onScroll(); } } }),
  EditorView.editorAttributes.of({ class: 'skin-has-ruler' }),
];

export function install(app: App): () => void {
  return registerEditorExtension(app, () => rulers);
}
