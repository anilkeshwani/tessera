import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { buildHunkPatch, buildLinesPatch, parsePatch } from '@/core/git/patch';
import type { DiffLine, FileDiff } from '@/core/git/patchTypes';
import type { Leaf } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { gitError, type OpenDiffSpec } from '../api';
import type { GitStoreImpl } from '../store';
import { codeHtml, highlightFile, type FileSpans } from './highlight';
import { describeSides, diffSides, emptyDiff } from './labels';
import { buildRows, changeStarts, displayPath, hunkEmphasis, type HunkEmphasis, type Layout, type Row } from './model';
import { registerDiffNav } from './navigation';
import { isDiagramDiff } from './diagramDiffCheck';
import { diagramSides } from './diagramSides';
import { openDiff, specOf } from './open';
import { layoutValue, watchLayout } from '@/core/skin/layout';

type CardsModule = typeof import('@/features/skin/editor/diffCards');

const LINE_H = 20;
const FILE_H = 36;
const HUNK_H = 28;
const NOTE_H = 30;
const GAP_H = 12;
/** diffHunks: cards. Space above each card, and its bottom edge. */
const CARD_GAP_H = 12;
const CARD_END_H = 8;
const CARD_SEP_H = 28;
/** Width of a line number column and of the +/- column, in characters. */
const SIGN_CH = 2;
const TAB = 4;

const LAYOUT_KEY = 'tessera:git-diff-layout';
const WRAP_KEY = 'tessera:git-diff-wrap';

function readPref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function writePref(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    // The choice lasts for this session only.
  }
}

interface Loaded {
  specKey: string;
  patch: string;
  files: FileDiff[];
  truncated: boolean;
}

/** Visual columns of a line with tabs expanded. */
function columns(text: string): number {
  if (text.indexOf('\t') < 0) return text.length;
  let n = 0;
  for (const c of text) n = c === '\t' ? n + TAB - (n % TAB) : n + 1;
  return n;
}

const lineKey = (h: number, l: number) => `${h}:${l}`;

/** The diff tab: a virtualized list of file sections in a unified or side-by-side layout. */
export function DiffView(props: { app: App; store: GitStoreImpl; leaf: Leaf }): JSX.Element {
  const { app, store } = props;
  const spec = createMemo<OpenDiffSpec | null>(() => specOf(props.leaf.viewState().state), null, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const specKey = () => JSON.stringify(spec());
  const textKey = (path: string) => JSON.stringify([specKey(), path]);
  const [layout, setLayoutSignal] = createSignal<Layout>(readPref(LAYOUT_KEY, 'unified') === 'split' ? 'split' : 'unified');
  const [wrapPref, setWrapPref] = createSignal(readPref(WRAP_KEY, '0') === '1');
  // Side-by-side always wraps, as delta does, so both halves stay readable without sideways scrolling.
  const wrap = () => wrapPref() || layout() === 'split';
  const [data, setData] = createSignal<Loaded | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<number>>(new Set());
  const [spanVersion, setSpanVersion] = createSignal(0);
  const [width, setWidth] = createSignal(800);
  const [charW, setCharW] = createSignal(7.2);
  const [selection, setSelection] = createSignal<{ f: number; keys: ReadonlySet<string> } | null>(null);
  const [scrollTop, setScrollTop] = createSignal(0);
  let list: VirtualListHandle | undefined;
  let root!: HTMLDivElement;
  let measure!: HTMLSpanElement;
  let spans = new Map<number, FileSpans | null>();
  let emphasis = new Map<string, HunkEmphasis>();
  const diagramSummaries = new WeakMap<FileDiff, Promise<string | null>>();
  let readSeq = 0;

  const setLayout = (l: Layout) => {
    writePref(LAYOUT_KEY, l);
    keepAnchor(() => setLayoutSignal(l));
  };
  const setWrap = (w: boolean) => {
    writePref(WRAP_KEY, w ? '1' : '0');
    keepAnchor(() => setWrapPref(w));
  };

  const files = () => data()?.files ?? [];

  // diffHunks: cards. The module loads the first time the option is on.
  const [cardsMod, setCardsMod] = createSignal<CardsModule | null>(null);
  const [cardsOn, setCardsOn] = createSignal(false);
  onCleanup(
    watchLayout('diffHunks', (v) => {
      // Before the list mounts there is no scroll position to keep.
      const set = (on: boolean) => (list ? keepAnchor(() => setCardsOn(on)) : setCardsOn(on));
      if (v !== 'cards') return set(false);
      void import('@/features/skin/editor/diffCards').then((m) => {
        if (layoutValue('diffHunks') !== 'cards') return;
        setCardsMod(() => m);
        set(true);
      });
    }),
  );
  const cards = () => cardsOn() && !!cardsMod();
  /** Card titles need headings outside the patch, from the same revision as its new side. */
  const [newTexts, setNewTexts] = createSignal<ReadonlyMap<string, string>>(new Map());
  createEffect(on([cards, data, spec], ([on, loaded, s]) => {
    let active = true;
    onCleanup(() => { active = false; });
    setNewTexts(new Map());
    if (!on || !s || loaded?.specKey !== specKey()) return;
    const request = s.request;
    for (const file of loaded.files) {
      const path = file.newPath;
      if (!path || !/\.(md|markdown|mdx)$/i.test(path)) continue;
      const key = textKey(path);
      let read: Promise<string | null> | undefined;
      if (request.kind === 'worktree' || request.kind === 'head') {
        const p = store.toVaultPath(path);
        if (p) read = app.vault.read(p);
      } else {
        const ref = request.kind === 'staged' ? '' : request.kind === 'range' ? request.to : request.ref;
        if (ref !== undefined) read = store.native?.showFile(store.vaultId, ref, path);
      }
      void read?.then(
        (text) => {
          if (active && text !== null) setNewTexts((m) => new Map(m).set(key, text));
        },
        () => {},
      );
    }
  }));
  const titles = createMemo(() => {
    const m = cardsMod();
    if (!cards() || !m) return [] as string[][];
    const texts = newTexts();
    return files().map((file) => {
      return m.hunkTitles(file, file.newPath ? texts.get(textKey(file.newPath)) : null);
    });
  });

  const rows = createMemo(() => buildRows(files(), layout(), collapsed(), cards()));

  // Line number columns fit the largest line number in the diff.
  const numCh = createMemo(() => {
    let max = 1;
    for (const f of files()) for (const h of f.hunks) max = Math.max(max, h.oldStart + h.oldLines, h.newStart + h.newLines);
    return Math.max(3, String(max).length);
  });
  /** Characters that fit in one code cell when wrapping. */
  const wrapCols = createMemo(() => {
    const gutterPx = (numCh() + 1) * charW() * (layout() === 'unified' ? 2 : 1) + SIGN_CH * charW() + 24;
    const cell = layout() === 'unified' ? width() - gutterPx : (width() - gutterPx * 2) / 2;
    return Math.max(20, Math.floor(cell / charW()));
  });
  const lineOf = (f: number, h: number, l: number): DiffLine | undefined => files()[f]?.hunks[h]?.lines[l];
  const linesFor = (text: string | undefined) => (text ? Math.max(1, Math.ceil(columns(text) / wrapCols())) : 1);
  const heightOf = (r: Row): number => {
    switch (r.k) {
      case 'file':
        return FILE_H;
      case 'hunk':
        return cards() ? HUNK_H + CARD_GAP_H : HUNK_H;
      case 'end':
        return CARD_END_H;
      case 'sep':
        return CARD_SEP_H;
      case 'note':
        return NOTE_H;
      case 'gap':
        return GAP_H;
      case 'line':
        return wrap() ? LINE_H * linesFor(lineOf(r.f, r.h, r.l)?.text) : LINE_H;
      case 'split':
        return LINE_H * Math.max(r.left >= 0 ? linesFor(lineOf(r.f, r.h, r.left)?.text) : 1, r.right >= 0 ? linesFor(lineOf(r.f, r.h, r.right)?.text) : 1);
    }
  };
  // Row tops, shared by the sticky header, navigation and scroll anchoring.
  const tops = createMemo(() => {
    const rs = rows();
    const out = new Float64Array(rs.length + 1);
    for (let i = 0; i < rs.length; i++) out[i + 1] = out[i] + heightOf(rs[i]);
    return out;
  });
  const fileRow = createMemo(() => {
    const out: number[] = [];
    rows().forEach((r, i) => r.k === 'file' && out.push(i));
    return out;
  });
  const changes = createMemo(() => changeStarts(rows(), files()));
  const rowAt = (y: number) => {
    const t = tops();
    let lo = 0;
    let hi = rows().length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (t[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const contentWidth = createMemo(() => {
    if (wrap()) return 0;
    let max = 0;
    for (const f of files()) for (const h of f.hunks) for (const l of h.lines) if (l.text.length > max) max = columns(l.text);
    return Math.ceil((max + (numCh() + 1) * 2 + SIGN_CH + 4) * charW()) + 24;
  });

  /** Runs `fn`, which changes row heights or order, and keeps the first visible line in place. */
  function keepAnchor(fn: () => void, reload?: Loaded): void {
    const el = list?.element;
    const before = rows();
    const y = el?.scrollTop ?? 0;
    const i = before.length ? rowAt(y) : 0;
    const r = before[i];
    const offset = y - (tops()[i] ?? 0);
    const oldFiles = files();
    const anchor = r ? { path: displayPath(oldFiles[r.f]), line: r.k === 'line' || r.k === 'split' ? lineIdentity(oldFiles, r) : null, kind: r.k } : null;
    batch(() => {
      if (reload) setData(reload);
      fn();
    });
    if (!el || !anchor) return;
    const after = rows();
    const nf = files();
    let target = -1;
    for (let k = 0; k < after.length; k++) {
      const a = after[k];
      if (displayPath(nf[a.f]) !== anchor.path) continue;
      if (target < 0 && a.k === 'file') target = k;
      if (anchor.line && (a.k === 'line' || a.k === 'split')) {
        const id = lineIdentity(nf, a);
        if (id && ((anchor.line.newLine !== null && id.newLine === anchor.line.newLine) || (anchor.line.newLine === null && id.oldLine === anchor.line.oldLine))) {
          target = k;
          break;
        }
      }
      if (!anchor.line && a.k === anchor.kind) {
        target = k;
        break;
      }
    }
    if (target >= 0) {
      el.scrollTop = tops()[target] + (target >= 0 && after[target].k === anchor.kind ? offset : 0);
      setScrollTop(el.scrollTop);
    }
  }

  function lineIdentity(fs: FileDiff[], r: Row): { oldLine: number | null; newLine: number | null } | null {
    if (r.k === 'line') {
      const l = fs[r.f]?.hunks[r.h]?.lines[r.l];
      return l ? { oldLine: l.oldLine, newLine: l.newLine } : null;
    }
    if (r.k === 'split') {
      const lines = fs[r.f]?.hunks[r.h]?.lines;
      const right = r.right >= 0 ? lines?.[r.right] : undefined;
      const left = r.left >= 0 ? lines?.[r.left] : undefined;
      return { oldLine: left?.oldLine ?? null, newLine: right?.newLine ?? null };
    }
    return null;
  }

  // Reading the diff.
  async function load(reason: 'open' | 'refresh'): Promise<void> {
    const s = spec();
    const git = store.native;
    if (!s || !git) return;
    const seq = ++readSeq;
    if (reason === 'open') {
      setLoading(true);
      performance.mark('git-diff:read-start');
    }
    try {
      const request = s.oldPath && s.request.paths
        ? { ...s.request, paths: [...s.request.paths, s.oldPath] }
        : s.request;
      const res = await git.diff(store.vaultId, request);
      if (seq !== readSeq) return;
      const prev = untrack(data);
      if (reason === 'refresh' && prev && prev.patch === res.patch && prev.truncated === res.truncated) return;
      const parsed = parsePatch(res.patch);
      const next: Loaded = { specKey: JSON.stringify(s), patch: res.patch, files: parsed, truncated: res.truncated };
      spans = new Map();
      emphasis = new Map();
      setError(null);
      if (reason === 'refresh' && prev) {
        keepAnchor(() => {
          setSelection(null);
          setCollapsed(new Set<number>());
        }, next);
      } else {
        batch(() => {
          setData(next);
          setCollapsed(new Set<number>());
          setSelection(null);
        });
        if (list) {
          list.element.scrollTop = 0;
          setScrollTop(0);
        }
      }
      scheduleHighlight();
    } catch (e) {
      if (seq === readSeq) setError(gitError(e).message);
    } finally {
      if (seq === readSeq) {
        setLoading(false);
        if (reason === 'open') requestAnimationFrame(() => performance.mark('git-diff:painted'));
      }
    }
  }

  createEffect(on(spec, () => void load('open')));
  // Working tree and index diffs follow the repository; a commit's diff never changes.
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      () => store.status(),
      () => {
        const k = untrack(spec)?.request.kind;
        if (k !== 'worktree' && k !== 'staged' && k !== 'head') return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => void load('refresh'), 150);
      },
      { defer: true },
    ),
  );
  onCleanup(() => clearTimeout(reloadTimer));

  // Syntax highlighting runs in idle slices, the file in view first, so the first paint never waits for it.
  let hlHandle = 0;
  let hlRunning = false;
  function scheduleHighlight(): void {
    if (hlRunning) return;
    hlRunning = true;
    const step = async (deadline?: IdleDeadline) => {
      const fs = files();
      const want = () => {
        const cur = fileRow().length ? (rows()[rowAt(scrollTop())]?.f ?? 0) : 0;
        if (!spans.has(cur) && fs[cur]) return cur;
        for (let i = 0; i < fs.length; i++) if (!spans.has(i)) return i;
        return -1;
      };
      let done = 0;
      const t0 = performance.now();
      for (;;) {
        const f = want();
        if (f < 0) {
          hlRunning = false;
          if (done) setSpanVersion((v) => v + 1);
          return;
        }
        spans.set(f, null);
        const file = fs[f];
        const result = await highlightFile(file);
        if (files() !== fs) {
          hlRunning = false;
          return scheduleHighlight();
        }
        spans.set(f, result);
        done++;
        const left = deadline ? deadline.timeRemaining() : 12 - (performance.now() - t0);
        if (left < 4) break;
      }
      setSpanVersion((v) => v + 1);
      hlHandle = typeof requestIdleCallback === 'function' ? requestIdleCallback((d) => void step(d), { timeout: 300 }) : (setTimeout(() => void step(), 16) as unknown as number);
    };
    // The first file in view goes right after the first paint.
    requestAnimationFrame(() => void step());
  }
  onCleanup(() => {
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(hlHandle);
    readSeq++;
  });

  const emphOf = (f: number, h: number) => {
    const key = `${f}:${h}`;
    let e = emphasis.get(key);
    if (!e) {
      e = hunkEmphasis(files()[f].hunks[h]);
      emphasis.set(key, e);
    }
    return e;
  };

  // The list mounts only once the diff has loaded, so it is measured and observed from its ref.
  const ro = new ResizeObserver(() => {
    if (!list) return;
    const w = list.element.clientWidth;
    if (w && Math.abs(w - untrack(width)) > 1) keepAnchor(() => setWidth(w));
  });
  onCleanup(() => ro.disconnect());
  const attachList = (h: VirtualListHandle) => {
    list = h;
    const w = measure.getBoundingClientRect().width / 10;
    if (w > 0) setCharW(w);
    setWidth(h.element.clientWidth || 800);
    ro.observe(h.element);
  };

  // Actions on hunks and lines.
  const kind = () => spec()?.request.kind;
  const actions = () => !!spec()?.actions && (kind() === 'worktree' || kind() === 'staged');

  async function apply(label: string, patches: string[], target: 'index' | 'worktree', reverse: boolean): Promise<void> {
    if (!patches.length) return;
    const ok = await store.run(label, async (git, id) => {
      for (const p of patches) await git.applyPatch(id, p, { target, reverse });
      return true;
    });
    if (!ok) void load('refresh');
  }

  async function hunkAction(f: number, h: number, what: 'stage' | 'unstage' | 'discard'): Promise<void> {
    const file = files()[f];
    if (!file) return;
    if (what === 'discard') {
      const ok = await app.ui.confirm({ title: 'Discard this change?', message: `The lines of this hunk in "${displayPath(file)}" return to their staged or committed text. This cannot be undone.`, confirmLabel: 'Discard', danger: true });
      if (!ok) return;
    }
    const patch = buildHunkPatch(file, h);
    if (what === 'stage') await apply('Staging hunk...', [patch], 'index', false);
    else if (what === 'unstage') await apply('Unstaging hunk...', [patch], 'index', true);
    else await apply('Discarding hunk...', [patch], 'worktree', true);
  }

  async function selectionAction(what: 'stage' | 'unstage' | 'discard'): Promise<void> {
    const sel = selection();
    if (!sel) return;
    const file = files()[sel.f];
    if (!file) return;
    const byHunk = new Map<number, number[]>();
    for (const k of sel.keys) {
      const [h, l] = k.split(':').map(Number);
      if (file.hunks[h]?.lines[l]?.kind === 'context') continue;
      (byHunk.get(h) ?? byHunk.set(h, []).get(h)!).push(l);
    }
    if (!byHunk.size) return;
    if (what === 'discard') {
      const n = [...byHunk.values()].reduce((s, a) => s + a.length, 0);
      const ok = await app.ui.confirm({ title: `Discard ${n} selected line${n === 1 ? '' : 's'}?`, message: `The selected changes in "${displayPath(file)}" are lost. This cannot be undone.`, confirmLabel: 'Discard', danger: true });
      if (!ok) return;
    }
    const reverse = what !== 'stage';
    // Later hunks first, so earlier patches still apply at their recorded positions.
    const patches = [...byHunk.entries()].sort((a, b) => b[0] - a[0]).map(([h, ls]) => buildLinesPatch(file, h, ls.sort((a, b) => a - b), reverse));
    if (what === 'stage') await apply('Staging lines...', patches, 'index', false);
    else if (what === 'unstage') await apply('Unstaging lines...', patches, 'index', true);
    else await apply('Discarding lines...', patches, 'worktree', true);
  }

  // Line selection in the gutter: click, drag or Shift-click within one file.
  let dragFrom: { f: number; h: number; l: number; row: number } | null = null;
  let anchorRow = -1;
  const selectRange = (fromRow: number, toRow: number) => {
    const rs = rows();
    const a = Math.min(fromRow, toRow);
    const b = Math.max(fromRow, toRow);
    const f = rs[fromRow].f;
    const keys = new Set<string>();
    for (let i = a; i <= b; i++) {
      const r = rs[i];
      if (r.f !== f) continue;
      if (r.k === 'line') keys.add(lineKey(r.h, r.l));
      else if (r.k === 'split') {
        if (r.left >= 0) keys.add(lineKey(r.h, r.left));
        if (r.right >= 0) keys.add(lineKey(r.h, r.right));
      }
    }
    setSelection({ f, keys });
  };
  const onGutterDown = (e: MouseEvent, row: number) => {
    if (!actions() || e.button !== 0) return;
    e.preventDefault();
    const r = rows()[row];
    if (r.k !== 'line' && r.k !== 'split') return;
    if (e.shiftKey && anchorRow >= 0 && rows()[anchorRow]?.f === r.f) {
      selectRange(anchorRow, row);
      return;
    }
    anchorRow = row;
    dragFrom = { f: r.f, h: r.h, l: r.k === 'line' ? r.l : r.left, row };
    selectRange(row, row);
    const up = () => {
      dragFrom = null;
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mouseup', up);
  };
  const onGutterEnter = (row: number) => {
    if (dragFrom && rows()[row]?.f === dragFrom.f) selectRange(dragFrom.row, row);
  };
  const isSelected = (f: number, h: number, l: number) => {
    const s = selection();
    return !!s && s.f === f && s.keys.has(lineKey(h, l));
  };

  // Navigation. F7 keeps its own position, so it moves on even when the diff is too short to scroll.
  const [cursor, setCursor] = createSignal(-1);
  let expectedTop = -1;
  const scrollToRow = (i: number) => {
    if (!list || i < 0) return;
    list.element.scrollTop = Math.max(0, tops()[i] - FILE_H - LINE_H * 2);
    expectedTop = list.element.scrollTop;
    setScrollTop(expectedTop);
  };
  const onListScroll = (t: number) => {
    setScrollTop(t);
    if (Math.abs(t - expectedTop) > 1) setCursor(-1);
  };
  createEffect(on(changes, () => setCursor(-1)));
  const currentRow = () => rowAt(scrollTop() + FILE_H + LINE_H * 2 + 1);
  const nextChange = (dir: 1 | -1) => {
    const cs = changes();
    if (!cs.length) return;
    let i = cursor();
    if (i < 0 || i >= cs.length) {
      const cur = currentRow();
      i = dir > 0 ? cs.findIndex((c) => c > cur) : cs.findLastIndex((c) => c < cur);
      if (i < 0) i = dir > 0 ? 0 : cs.length - 1;
    } else i = (i + dir + cs.length) % cs.length;
    setCursor(i);
    scrollToRow(cs[i]);
  };
  /** Rows of the change the cursor is on: from its first row to the last row of the block. */
  const currentBlock = createMemo(() => {
    const start = changes()[cursor()];
    if (start === undefined) return null;
    const rs = rows();
    const fs = files();
    let end = start;
    const changed = (r: Row) => {
      if (r.k === 'line') return fs[r.f].hunks[r.h].lines[r.l].kind !== 'context';
      if (r.k === 'split') {
        const lines = fs[r.f].hunks[r.h].lines;
        return (r.left >= 0 && lines[r.left].kind !== 'context') || (r.right >= 0 && lines[r.right].kind !== 'context');
      }
      return false;
    };
    while (end + 1 < rs.length && changed(rs[end + 1])) end++;
    return { from: start, to: end };
  });
  const isCurrent = (index: number) => {
    const b = currentBlock();
    return !!b && index >= b.from && index <= b.to;
  };
  const nextFile = (dir: 1 | -1) => {
    const fr = fileRow();
    if (!fr.length) return;
    const cur = rowAt(scrollTop() + 1);
    const target = dir > 0 ? fr.find((c) => c > cur) ?? fr[fr.length - 1] : [...fr].reverse().find((c) => c < cur - 0) ?? 0;
    if (!list) return;
    list.element.scrollTop = tops()[target];
    setScrollTop(list.element.scrollTop);
  };

  const vaultPathOf = (f: FileDiff) => (f.newPath ? store.toVaultPath(f.newPath) : null);
  /** A diagram in a multi-file diff opens its own shape-level diff, for the same two sides. */
  const diagramPath = (file: FileDiff) => {
    const sp = spec();
    const path = file.newPath ?? file.oldPath;
    if (!sp || !path || data()?.specKey !== specKey() || (sp.request.paths?.length === 1 && !sp.text)) return null;
    return isDiagramDiff(app, { ...sp, text: false, request: { ...sp.request, paths: [path] } }) ? path : null;
  };
  const openDiagramDiff = (file: FileDiff, path: string) => {
    const sp = spec();
    const oldPath = file.oldPath && file.oldPath !== path ? file.oldPath : undefined;
    if (sp) openDiff(app, { request: { ...sp.request, paths: [path] }, oldPath, title: `${sp.title}: ${path.slice(path.lastIndexOf('/') + 1)}` }, { target: 'tab' });
  };

  async function readDiagramSummary(file: FileDiff, sp: OpenDiffSpec): Promise<string | null> {
    const sides = diagramSides(app, store, sp.request, file);
    const [{ readDiagram }, { diffDiagrams, diagramSummaryLine }, oldText, newText] = await Promise.all([
      import('@/features/diagrams/model/reader'),
      import('@/features/diagrams/model/diff'),
      sides.old(),
      sides.new(),
    ]);
    if ((file.oldPath && oldText === null) || (file.newPath && newText === null)) return null;
    // The diagram view compares an added or deleted file with an empty page, so the line counts the same shapes.
    const empty = '<mxfile><diagram id="empty" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
    const oldDoc = readDiagram(oldText ?? empty);
    const newDoc = readDiagram(newText ?? empty);
    if ('error' in oldDoc || 'error' in newDoc) return null;
    return diagramSummaryLine(diffDiagrams(oldDoc, newDoc));
  }

  const openFileAt = (f: number, line?: number | null) => {
    const file = files()[f];
    if (!file) return;
    const p = vaultPathOf(file);
    if (!p || !app.vault.get(p)) {
      app.ui.notice(p === null ? 'This file is outside the vault folder' : 'The file does not exist in the working tree');
      return;
    }
    const first = line ?? file.hunks[0]?.newStart ?? 1;
    void app.workspace.openFile(p, { target: 'tab', state: { line: Math.max(0, first - 1) } });
  };

  const copyPatch = async () => {
    try {
      await navigator.clipboard.writeText(data()?.patch ?? '');
      app.ui.notice('Copied the patch');
    } catch {
      app.ui.notice('Clipboard access was blocked', { kind: 'error' });
    }
  };

  const toggleFile = (f: number) =>
    keepAnchor(() =>
      setCollapsed((c) => {
        const n = new Set(c);
        if (n.has(f)) n.delete(f);
        else n.add(f);
        return n;
      }),
    );

  onMount(() => {
    if (app.workspace.activeLeaf() === props.leaf) root.focus({ preventScroll: true });
  });

  /** A button label with the key now bound to the command. */
  const keyed = (text: string, id: string, fallback: string) => `${text} (${app.commands.keyLabel(id) ?? fallback})`;

  onCleanup(registerDiffNav(props.leaf, { change: nextChange }));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && selection()) {
      e.stopPropagation();
      setSelection(null);
    }
  };

  const totals = createMemo(() => {
    let add = 0;
    let del = 0;
    for (const f of files()) {
      add += f.additions;
      del += f.deletions;
    }
    return { add, del, n: files().length };
  });

  // Rendering.
  const sign = (l: DiffLine) => (l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ');
  const code = (f: number, h: number, li: number, l: DiffLine) => {
    spanVersion();
    const sp = spans.get(f)?.[h]?.[li];
    const em = l.kind === 'context' ? undefined : emphOf(f, h).ranges.get(li);
    return codeHtml(l.text, sp, em, l.kind === 'add' ? 'gd-em-add' : 'gd-em-del');
  };
  const lineClass = (f: number, h: number, li: number, l: DiffLine) =>
    `gd-${l.kind}${l.kind !== 'context' && emphOf(f, h).wsOnly.has(li) ? ' is-ws' : ''}${isSelected(f, h, li) ? ' is-sel' : ''}`;

  const Eol = (p: { line: DiffLine }) => (
    <Show when={p.line.noNewline}>
      <span class="gd-eol" title="No newline at end of file">
        <Icon name="ban" size={11} />
      </span>
    </Show>
  );

  const UnifiedLine = (p: { row: Extract<Row, { k: 'line' }>; index: number }) => {
    const l = () => lineOf(p.row.f, p.row.h, p.row.l)!;
    return (
      <div class={`gd-line ${lineClass(p.row.f, p.row.h, p.row.l, l())}`} classList={{ 'is-current': isCurrent(p.index) }} onDblClick={() => openFileAt(p.row.f, l().newLine ?? l().oldLine)}>
        <span class="gd-gutter" onMouseDown={(e) => onGutterDown(e, p.index)} onMouseEnter={() => onGutterEnter(p.index)}>
          <span class="gd-num">{l().oldLine ?? ''}</span>
          <span class="gd-num">{l().newLine ?? ''}</span>
          <span class="gd-sign">{sign(l())}</span>
        </span>
        <span class="gd-code" innerHTML={code(p.row.f, p.row.h, p.row.l, l())} />
        <Eol line={l()} />
      </div>
    );
  };

  const SplitCell = (p: { f: number; h: number; li: number; side: 'left' | 'right'; index: number }) => (
    <Show when={p.li >= 0} fallback={<div class={`gd-cell gd-${p.side} gd-empty`} />}>
      {(() => {
        const l = () => lineOf(p.f, p.h, p.li)!;
        return (
          <div class={`gd-cell gd-${p.side} ${lineClass(p.f, p.h, p.li, l())}`} classList={{ 'is-current': isCurrent(p.index) }} onDblClick={() => openFileAt(p.f, l().newLine ?? null)}>
            <span class="gd-gutter" onMouseDown={(e) => onGutterDown(e, p.index)} onMouseEnter={() => onGutterEnter(p.index)}>
              <span class="gd-num">{p.side === 'left' ? l().oldLine ?? '' : l().newLine ?? ''}</span>
              <span class="gd-sign">{sign(l())}</span>
            </span>
            <span class="gd-code" innerHTML={code(p.f, p.h, p.li, l())} />
            <Eol line={l()} />
          </div>
        );
      })()}
    </Show>
  );

  const Bar = (p: { add: number; del: number }) => {
    // Five blocks split in proportion, as GitHub draws them.
    const blocks = () => {
      const total = p.add + p.del;
      if (!total) return ['n', 'n', 'n', 'n', 'n'];
      const a = Math.round((p.add / total) * 5);
      return Array.from({ length: 5 }, (_, i) => (i < a ? 'a' : 'd'));
    };
    return (
      <span class="gd-bar" aria-hidden="true">
        <For each={blocks()}>{(b) => <span class={`gd-bar-${b}`} />}</For>
      </span>
    );
  };

  const DiagramSummary = (p: { file: FileDiff }) => {
    const [visible, setVisible] = createSignal(false);
    const [summary, setSummary] = createSignal<string | null>(null);
    let label!: HTMLSpanElement;
    onMount(() => {
      const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
      observer.observe(label.parentElement!);
      onCleanup(() => observer.disconnect());
    });
    createEffect(on([visible, () => p.file, spec, data], ([inView, file, sp, loaded]) => {
      if (!inView || !sp || loaded?.specKey !== JSON.stringify(sp)) return;
      let current = true;
      onCleanup(() => { current = false; });
      let pending = diagramSummaries.get(file);
      if (!pending) {
        pending = readDiagramSummary(file, sp).catch(() => null);
        diagramSummaries.set(file, pending);
      }
      void pending.then((line) => { if (current) setSummary(line); });
    }));
    createEffect(on(() => p.file, () => setSummary(null)));
    return <span ref={label} class="gd-diagram-summary" hidden={!summary()} title={summary() ?? undefined}>{summary()}</span>;
  };

  const FileHeader = (p: { f: number; sticky?: boolean }) => {
    const file = () => files()[p.f];
    const path = () => displayPath(file());
    const dir = () => {
      const i = path().lastIndexOf('/');
      return i < 0 ? '' : path().slice(0, i + 1);
    };
    const name = () => path().slice(path().lastIndexOf('/') + 1);
    const outside = () => vaultPathOf(file()) === null && !!file().newPath;
    return (
      <div class="gd-file" classList={{ 'is-collapsed': collapsed().has(p.f), 'is-sticky': p.sticky }}>
        <button type="button" class="gd-file-toggle" aria-expanded={!collapsed().has(p.f)} onClick={() => toggleFile(p.f)} title={path()}>
          <Icon name="chevron-right" size={14} class="gd-chevron" />
          <span class={`gd-status gd-status-${file().status}`}>{file().status === 'renamed' ? 'R' : file().status === 'added' ? 'A' : file().status === 'deleted' ? 'D' : file().status === 'copied' ? 'C' : 'M'}</span>
          <span class="gd-path">
            <Show when={file().status === 'renamed' || file().status === 'copied'}>
              <span class="gd-dir">{file().oldPath}</span>
              <Icon name="arrow-right" size={12} class="gd-rename-arrow" />
            </Show>
            <span class="gd-dir">{dir()}</span>
            <span class="gd-name">{name()}</span>
          </span>
        </button>
        <span class="gd-file-fill" />
        <Show when={file().binary}>
          <span class="gd-tag">Binary</span>
        </Show>
        <Show when={!file().binary}>
          <span class="gd-counts">
            <span class="gd-count-add">+{file().additions}</span>
            <span class="gd-count-del">−{file().deletions}</span>
          </span>
          <Bar add={file().additions} del={file().deletions} />
        </Show>
        <Show when={diagramPath(file())}>
          {(dp) => <>
            <Show when={spec()?.request.paths?.length !== 1}>
              <DiagramSummary file={file()} />
            </Show>
            <button type="button" class="gd-hunk-btn" onClick={() => openDiagramDiff(file(), dp())}>
              Open diagram diff
            </button>
          </>}
        </Show>
        <IconButton icon="file-text" label={outside() ? 'Outside the vault' : 'Open file'} size={14} class="gd-file-open" disabled={!file().newPath || outside()} onClick={() => openFileAt(p.f)} />
      </div>
    );
  };

  const HunkHeader = (p: { row: Extract<Row, { k: 'hunk' }> }) => {
    const hunk = () => files()[p.row.f].hunks[p.row.h];
    return (
      <div class="gd-hunk">
        <Show when={cards()}>
          <span class="gd-hunk-title">{titles()[p.row.f]?.[p.row.h] || 'Change'}</span>
        </Show>
        <span class="gd-hunk-range">{`@@ -${hunk().oldStart},${hunk().oldLines} +${hunk().newStart},${hunk().newLines} @@`}</span>
        <span class="gd-hunk-section">{hunk().section.trim()}</span>
        <Show when={actions()}>
          <span class="gd-hunk-actions">
            <Show
              when={kind() === 'worktree'}
              fallback={
                <button type="button" class="gd-hunk-btn" title="Move this hunk back out of the index" onClick={() => void hunkAction(p.row.f, p.row.h, 'unstage')}>
                  Unstage hunk
                </button>
              }
            >
              <button type="button" class="gd-hunk-btn" title="Return this hunk to its staged or committed text" onClick={() => void hunkAction(p.row.f, p.row.h, 'discard')}>
                Discard hunk
              </button>
              <button type="button" class="gd-hunk-btn is-primary" title="Add this hunk to the index" onClick={() => void hunkAction(p.row.f, p.row.h, 'stage')}>
                Stage hunk
              </button>
            </Show>
          </span>
        </Show>
      </div>
    );
  };

  const renderRow = (r: Row, index: () => number): JSX.Element => {
    switch (r.k) {
      case 'file':
        return <FileHeader f={r.f} />;
      case 'hunk':
        return <HunkHeader row={r} />;
      case 'line':
        return <UnifiedLine row={r} index={index()} />;
      case 'split':
        return (
          <div class="gd-split">
            <SplitCell f={r.f} h={r.h} li={r.left} side="left" index={index()} />
            <SplitCell f={r.f} h={r.h} li={r.right} side="right" index={index()} />
          </div>
        );
      case 'note':
        return <div class="gd-note">{r.text}</div>;
      case 'gap':
        return <div class="gd-gap" />;
      case 'end':
        return <div class="gd-card-end" />;
      case 'sep':
        return (
          <div class="gd-card-sep">
            <span>{r.n === 1 ? '1 unchanged line' : `${r.n} unchanged lines`}</span>
          </div>
        );
    }
  };

  // The header of the file at the top of the viewport stays pinned; the next header pushes it up.
  const stickyLayer = (top: () => number) => {
    const state = createMemo(() => {
      const y = top();
      const fr = fileRow();
      if (!fr.length) return null;
      const t = tops();
      let k = 0;
      while (k + 1 < fr.length && t[fr[k + 1]] <= y) k++;
      if (t[fr[k]] > y) return null;
      const next = fr[k + 1] !== undefined ? t[fr[k + 1]] : Infinity;
      return { f: rows()[fr[k]].f, shift: Math.min(0, next - y - FILE_H) };
    });
    return (
      <Show when={state()}>
        {(s) => (
          <div class="gd-sticky" style={{ transform: `translateY(${s().shift}px)` }}>
            <FileHeader f={s().f} sticky />
          </div>
        )}
      </Show>
    );
  };

  const selChanged = createMemo(() => {
    const s = selection();
    if (!s) return 0;
    let n = 0;
    for (const k of s.keys) {
      const [h, l] = k.split(':').map(Number);
      if (files()[s.f]?.hunks[h]?.lines[l]?.kind !== 'context') n++;
    }
    return n;
  });

  return (
    <div class="gd" ref={root} tabIndex={-1} onKeyDown={onKeyDown} classList={{ 'is-split': layout() === 'split', 'is-wrap': wrap(), 'is-cards': cards() }} style={{ '--gd-num-ch': String(numCh()), '--gd-content-w': `${contentWidth()}px` }}>
      <span class="gd-measure" ref={measure} aria-hidden="true">
        0000000000
      </span>
      <Show when={spec()}>
        {(sp) => {
          const sides = () => diffSides(sp().request);
          return (
            <div class="gd-sides" role="group" aria-label={describeSides(sp().request)} data-testid="git-diff-sides">
              <span class="gd-sides-label">Comparing</span>
              <span class="gd-side gd-side-from" title="Left side: the removed lines">
                <span class="gd-side-mark" aria-hidden="true">−</span>
                {sides().from}
              </span>
              <Icon name="arrow-right" size={12} class="gd-side-arrow" />
              <span class="gd-side gd-side-to" title="Right side: the added lines">
                <span class="gd-side-mark" aria-hidden="true">+</span>
                {sides().to}
              </span>
              <span class="gd-sides-scope">{sides().scope}</span>
              <Show when={!actions()}>
                <span class="gd-sides-ro">Read only</span>
              </Show>
            </div>
          );
        }}
      </Show>
      <div class="gd-toolbar">
        <span class="gd-summary">
          <Show when={data()} fallback={loading() ? 'Reading changes...' : ''}>
            <Show when={totals().n} fallback="No files changed">
              {totals().n} file{totals().n === 1 ? '' : 's'} changed
              <span class="gd-count-add">+{totals().add}</span>
              <span class="gd-count-del">−{totals().del}</span>
            </Show>
          </Show>
        </span>
        <Show when={actions() && selChanged() > 0}>
          <span class="gd-selbar">
            <span class="gd-selcount">{selChanged()} line{selChanged() === 1 ? '' : 's'}</span>
            <Show
              when={kind() === 'worktree'}
              fallback={
                <button type="button" class="gd-hunk-btn is-primary" onClick={() => void selectionAction('unstage')}>
                  Unstage selected lines
                </button>
              }
            >
              <button type="button" class="gd-hunk-btn" onClick={() => void selectionAction('discard')}>
                Discard
              </button>
              <button type="button" class="gd-hunk-btn is-primary" onClick={() => void selectionAction('stage')}>
                Stage selected lines
              </button>
            </Show>
            <IconButton icon="x" label="Clear selection" size={14} onClick={() => setSelection(null)} />
          </span>
        </Show>
        <span class="gd-toolbar-fill" />
        <span class="gd-changepos" role="status" aria-live="polite">
          <Show when={cursor() >= 0}>{`Change ${cursor() + 1} of ${changes().length}`}</Show>
        </span>
        <IconButton icon="arrow-up" label={keyed('Previous change', 'git:previous-change', 'Shift+F7')} size={16} onClick={() => nextChange(-1)} disabled={!changes().length} />
        <IconButton icon="arrow-down" label={keyed('Next change', 'git:next-change', 'F7')} size={16} onClick={() => nextChange(1)} disabled={!changes().length} />
        <span class="gd-sep" />
        <IconButton icon="chevron-up" label="Previous file" size={16} onClick={() => nextFile(-1)} disabled={totals().n < 2} />
        <IconButton icon="chevron-down" label="Next file" size={16} onClick={() => nextFile(1)} disabled={totals().n < 2} />
        <span class="gd-sep" />
        <div class="seg gd-seg" role="group" aria-label="Layout">
          <button type="button" class="seg-item" classList={{ 'is-on': layout() === 'unified' }} aria-pressed={layout() === 'unified'} onClick={() => setLayout('unified')}>
            Unified
          </button>
          <button type="button" class="seg-item" classList={{ 'is-on': layout() === 'split' }} aria-pressed={layout() === 'split'} onClick={() => setLayout('split')}>
            Side by side
          </button>
        </div>
        <IconButton icon="wrap-text" label={layout() === 'split' ? 'Side by side always wraps' : wrapPref() ? 'Turn off word wrap' : 'Turn on word wrap'} size={16} active={wrap()} disabled={layout() === 'split'} onClick={() => setWrap(!wrapPref())} />
        <IconButton icon="copy" label="Copy patch" size={16} onClick={() => void copyPatch()} disabled={!data()?.patch} />
      </div>
      <Show when={data()?.truncated}>
        <div class="gd-banner">This diff is too large to show in full. It stops after {totals().n} files; open single files from Source control to see the rest.</div>
      </Show>
      <Show
        when={!error()}
        fallback={
          <div class="gd-state">
            <Icon name="triangle-alert" size={24} />
            <div>{error()}</div>
          </div>
        }
      >
        <Show
          when={data() && files().length}
          fallback={
            <div class="gd-state">
              <Show when={!loading()} fallback={<div class="ps-spinner" />}>
                <Icon name="check" size={24} />
                <div class="gd-state-title">{emptyDiff(spec()?.request ?? { kind: 'head' }).title}</div>
                <div class="gd-state-hint">{emptyDiff(spec()?.request ?? { kind: 'head' }).hint}</div>
                <Show when={kind() === 'worktree' || kind() === 'staged' || kind() === 'head'}>
                  <button type="button" class="btn btn-default gd-state-action" onClick={() => app.workspace.revealPane('git')}>
                    Open source control
                  </button>
                </Show>
              </Show>
            </div>
          }
        >
          <VirtualList
            items={rows()}
            rowHeight={(r) => heightOf(r)}
            class="gd-list"
            overscan={12}
            ref={attachList}
            onScroll={onListScroll}
            overlay={stickyLayer}
            aria-label="Diff"
          >
            {(r, i) => renderRow(r, i)}
          </VirtualList>
        </Show>
      </Show>
    </div>
  );
}
