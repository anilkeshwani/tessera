import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { type EditorState, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { TreeFragment, type SyntaxNode, type Tree } from '@lezer/common';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { canDetectCode, codeLanguage } from './languages';
import { DetectionCache, MAX_CODE_LENGTH } from './detect';
import { codeLabels, codeLabelsChanged } from './state';
import { ctxOf, refreshLive, visualMode } from '../live/context';
import { blockWidgetShown } from '../live/blocks';
import { minimalChange } from '../doc/registry';

interface Block {
  from: number;
  to: number;
  dirty: boolean;
  language: string;
  held: boolean;
  code?: string;
  tree?: Tree;
}

export function codeEdit(u: Pick<ViewUpdate, 'changes' | 'startState' | 'state'>): boolean {
  let relevant = false;
  u.changes.iterChanges((from, to, a, b, inserted) => {
    if (relevant) return;
    // Fence and container edits can expose code beyond the edited range.
    if (/[`~>\r\n]/.test(inserted.toString()) || /[`~>\r\n]/.test(u.startState.sliceDoc(from, to))) {
      relevant = true;
      return;
    }
    for (const pos of [from, to]) for (let node = syntaxTree(u.startState).resolveInner(pos, pos === from ? 1 : -1); node; node = node.parent!) {
      if (node.name === 'FencedCode') { relevant = true; return; }
    }
    if (from === to && /^[\p{L}\p{N}]+$/u.test(inserted.toString())) return;
    for (const [state, positions] of [[u.startState, [from, to]], [u.state, [a, b]]] as const) for (const pos of positions) {
      const line = state.doc.lineAt(pos);
      if (/[`~]{3}/.test(state.sliceDoc(line.from, Math.min(line.to, line.from + 256)))) relevant = true;
    }
  });
  return relevant;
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
    if (u.docChanged && !codeEdit(u)) {
      this.revision++;
      return;
    }
    if (u.viewportChanged) for (const block of this.blocks.values()) block.dirty = true;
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
    const alive = () => {
      if (this.destroyed) return false;
      if (revision === this.revision) return true;
      if (this.timer === undefined) this.schedule();
      return false;
    };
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
      const block: Block = { from, to: node.to, dirty: false, language, held: !!language && !detected, code };
      const marks: Range<Decoration>[] = [];
      const grammar = language ? codeLanguage(language) : null;
      if (grammar) {
        const support = await grammar.load().catch(() => null);
        if (!alive()) return;
        if (support) {
          let fragments: readonly TreeFragment[] = [];
          if (old?.tree && old.code !== undefined && old.language === language) {
            const change = minimalChange(old.code, code);
            fragments = TreeFragment.addTree(old.tree);
            if (change) fragments = TreeFragment.applyChanges(fragments, [{ fromA: change.from, toA: change.to, fromB: change.from, toB: change.from + change.insert.length }]);
          }
          const parse = support.language.parser.startParse(code, fragments);
          let tree: Tree | null | undefined = old?.code === code && old.language === language ? old.tree : undefined;
          while (!tree) {
            const deadline = performance.now() + 6;
            do { tree = parse.advance(); } while (!tree && performance.now() < deadline);
            if (!tree) await new Promise<void>(resolve => {
              this.resume = resolve;
              this.yieldTimer = setTimeout(() => { this.yieldTimer = undefined; this.resume = undefined; resolve(); }, 0);
            });
            if (!alive()) return;
          }
          block.tree = tree;
          for (const visible of view.visibleRanges) for (const range of ranges) {
            const from = Math.max(visible.from, range.from), to = Math.min(visible.to, range.to);
            if (from >= to) continue;
            const offset = range.from - range.offset;
            highlightTree(tree, classHighlighter, (a, b, cls) => {
              marks.push(Decoration.mark({ class: cls }).range(a + offset, b + offset));
            }, from - offset, to - offset);
          }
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
    const labelsChanged = labels.size !== previous.size || [...labels].some(([from, lang]) => previous.get(from) !== lang);
    if (changed || labelsChanged) {
      this.decorations = decorations;
      view.dispatch(labelsChanged ? { effects: codeLabelsChanged.of(labels) } : {});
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
