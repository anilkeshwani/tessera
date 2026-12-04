import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { type EditorState, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { canDetectCode, codeLanguage } from './languages';
import { DetectionCache, MAX_CODE_LENGTH } from './detect';
import { codeLabels, codeLabelsChanged } from './state';
import { ctxOf, refreshLive, visualMode } from '../live/context';
import { blockWidgetShown } from '../live/blocks';

interface Block {
  from: number;
  to: number;
  dirty: boolean;
  language: string;
  held: boolean;
}

/** CodeText ranges omit Markdown container prefixes, including nested quote markers. */
export function fencedCodeText(state: EditorState, node: SyntaxNode): { code: string; ranges: { from: number; to: number; offset: number }[] } {
  const ranges: { from: number; to: number; offset: number }[] = [];
  let code = '';
  for (const child of node.getChildren('CodeText')) {
    ranges.push({ from: child.from, to: child.to, offset: code.length });
    code += state.sliceDoc(child.from, child.to);
  }
  return { code, ranges };
}

class CodePreview {
  decorations: DecorationSet = Decoration.none;
  private blocks = new Map<number, Block>();
  private cache = new DetectionCache();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private yieldTimer: ReturnType<typeof setTimeout> | undefined;
  private resume: (() => void) | undefined;
  private revision = 0;
  private destroyed = false;
  private inView: boolean;
  private detectionEnabled: boolean;
  constructor(private view: EditorView) {
    this.inView = view.inView;
    this.detectionEnabled = ctxOf(view.state).app?.settings.store.editor.detectCodeLanguage !== false;
    this.schedule();
  }

  update(u: ViewUpdate): void {
    if (u.transactions.some(tr => tr.effects.some(e => e.is(codeLabelsChanged)))) return;
    const visibilityChanged = this.inView !== u.view.inView;
    this.inView = u.view.inView;
    if (u.docChanged && this.blocks.size) {
      this.decorations = this.decorations.map(u.changes);
      const mapped = new Map<number, Block>();
      for (const block of this.blocks.values()) {
        const dirty = block.dirty || u.changes.touchesRange(block.from, block.to);
        const from = u.changes.mapPos(block.from, 1), to = u.changes.mapPos(block.to, -1);
        if (from < to) mapped.set(from, { ...block, from, to, dirty: !!dirty });
      }
      this.blocks = mapped;
    }
    const detect = ctxOf(u.state).app?.settings.store.editor.detectCodeLanguage !== false;
    const configurationChanged = this.detectionEnabled !== detect || u.startState.facet(visualMode) !== u.state.facet(visualMode);
    this.detectionEnabled = detect;
    const refreshed = configurationChanged || u.transactions.some(tr => tr.effects.some(e => e.is(refreshLive)));
    if (configurationChanged) {
      this.blocks.clear();
      this.decorations = Decoration.none;
    }
    if (u.selectionSet) for (const block of this.blocks.values()) {
      if (block.held && !u.state.selection.ranges.some(r => r.from >= block.from && r.to <= block.to)) {
        block.dirty = true;
      }
    }
    if (u.docChanged || u.viewportChanged || u.selectionSet || visibilityChanged || refreshed || syntaxTree(u.state) !== syntaxTree(u.startState)) this.schedule();
  }

  private schedule(): void {
    this.revision++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.paint(); }, 80);
  }

  private async paint(): Promise<void> {
    const view = this.view, state = view.state, revision = this.revision;
    const alive = () => !this.destroyed && revision === this.revision;
    const enabled = view.inView && ctxOf(state).app?.settings.store.editor.detectCodeLanguage !== false && !state.facet(visualMode);
    const found = new Map<number, SyntaxNode>();
    if (enabled) for (const range of view.visibleRanges) syntaxTree(state).iterate({
      ...range,
      enter: ref => {
        if (!view.dom.classList.contains('is-source-mode') && blockWidgetShown(state, ref.node)) return false;
        if (ref.name !== 'FencedCode') return;
        if (ref.to - ref.from > MAX_CODE_LENGTH) return false;
        const info = ref.node.getChild('CodeInfo');
        if (canDetectCode(info ? state.sliceDoc(info.from, info.to) : '')) found.set(ref.from, ref.node);
        return false;
      },
    });
    const labels = new Map<number, string>();
    const nextBlocks = new Map(this.blocks);
    let decorations = this.decorations;
    let changed = false;
    for (const [from, block] of this.blocks) if (!found.has(from)) {
      decorations = decorations.update({ filter: (a, b) => b <= block.from || a >= block.to });
      nextBlocks.delete(from);
      changed = true;
    }
    for (const [from, node] of found) {
      const old = this.blocks.get(from);
      if (old && !old.dirty && old.to === node.to) {
        if (old.language) labels.set(from, old.language);
        continue;
      }
      const { code, ranges } = fencedCodeText(state, node);
      const detected = this.cache.get(code);
      const editing = state.selection.ranges.some(r => r.from >= node.from && r.to <= node.to);
      const language = detected?.language ?? (editing && code.trim() ? old?.language ?? '' : '');
      const block = { from, to: node.to, dirty: false, language, held: !!language && !detected };
      const marks: Range<Decoration>[] = [];
      const grammar = language ? codeLanguage(language) : null;
      if (grammar) {
        const support = await grammar.load().catch(() => null);
        if (!alive()) return;
        if (support) {
          const parse = support.language.parser.startParse(code);
          let tree;
          do {
            const deadline = performance.now() + 6;
            do { tree = parse.advance(); } while (!tree && performance.now() < deadline);
            if (!tree) await new Promise<void>(resolve => {
              this.resume = resolve;
              this.yieldTimer = setTimeout(() => { this.yieldTimer = undefined; this.resume = undefined; resolve(); }, 0);
            });
            if (!alive()) return;
          } while (!tree);
          let rangeIndex = 0;
          highlightTree(tree, classHighlighter, (a, b, cls) => {
            while (rangeIndex < ranges.length && ranges[rangeIndex].offset + ranges[rangeIndex].to - ranges[rangeIndex].from <= a) rangeIndex++;
            for (let i = rangeIndex; i < ranges.length && ranges[i].offset < b; i++) {
              const r = ranges[i];
              const start = r.from + Math.max(0, a - r.offset), end = Math.min(r.to, r.from + b - r.offset);
              if (end > start) marks.push(Decoration.mark({ class: cls }).range(start, end));
            }
          });
        }
      }
      if (!alive()) return;
      decorations = decorations.update({ filter: (a, b) => b <= from || a >= node.to, add: marks, sort: true });
      nextBlocks.set(from, block);
      if (language) labels.set(from, language);
      changed = true;
    }
    if (!alive()) return;
    this.blocks = nextBlocks;
    const previous = state.field(codeLabels);
    if (changed || labels.size !== previous.size || [...labels].some(([from, lang]) => previous.get(from) !== lang)) {
      this.decorations = decorations;
      view.dispatch({ effects: codeLabelsChanged.of(labels) });
    }
  }

  destroy(): void {
    this.destroyed = true;
    clearTimeout(this.timer);
    clearTimeout(this.yieldTimer);
    this.resume?.();
    this.blocks.clear();
  }
}

export const detectedCodePreview = [codeLabels, ViewPlugin.fromClass(CodePreview, { decorations: p => p.decorations })];
