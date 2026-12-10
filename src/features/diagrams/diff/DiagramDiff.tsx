import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { EngineFrame } from '../engine';
import { describeCell, describeChange, diffDiagrams, filterLayout, type CellDiff, type DiagramDiff as Diff, type PageDiff } from '../model/diff';
import { readDiagram, type DiagramCell, type DiagramDoc } from '../model/reader';
import type { FrameEvents, Mark } from '../protocol';
import { readFrameTheme } from '../frameTheme';
import '../diagrams.css';
import './diff.css';

const HIDE_LAYOUT_KEY = 'diagrams:diff-hide-layout';
const EMPTY = '<mxfile><diagram id="empty" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

export interface DiagramDiffProps {
  app: App;
  /** Text of each side; null when the file does not exist there (added or deleted). */
  readOld: () => Promise<string | null>;
  readNew: () => Promise<string | null>;
  oldLabel: string;
  newLabel: string;
  /** Hooks the view into "Next change" and "Previous change" (F7, Shift+F7). */
  registerNav?: (nav: { change(dir: 1 | -1): void }) => () => void;
  /** Opens the text diff of the same file; absent where there is none (two vault files). */
  onShowXml?: () => void;
}

type Loaded =
  | { ok: true; oldText: string; newText: string; oldDoc: DiagramDoc; newDoc: DiagramDoc; diff: Diff }
  | { ok: false; reason: string };

type Side = 'old' | 'new';
type Point = { x: number; y: number };
const SIGN = { added: '+', removed: '−', changed: '~' } as const;

function load(oldText: string | null, newText: string | null): Loaded {
  if (oldText === null && newText === null) return { ok: false, reason: 'Neither side has this diagram.' };
  const parse = (text: string | null, side: string): DiagramDoc | string => {
    const r = readDiagram(text ?? EMPTY);
    if ('error' in r) return `The ${side} version cannot be compared shape by shape: ${r.message}`;
    if (r.ambiguous) return `The ${side} version has repeated page or shape ids, so shapes cannot be matched.`;
    return r;
  };
  const a = parse(oldText, 'old');
  if (typeof a === 'string') return { ok: false, reason: a };
  const b = parse(newText, 'new');
  if (typeof b === 'string') return { ok: false, reason: b };
  return { ok: true, oldText: oldText ?? EMPTY, newText: newText ?? EMPTY, oldDoc: a, newDoc: b, diff: diffDiagrams(a, b) };
}

function shapeCenters(cells: DiagramCell[]) {
  const byId = new Map(cells.map((cell) => [cell.id, cell]));
  const origins = new Map<DiagramCell, Point | null>();
  const origin = (cell: DiagramCell) => {
    const chain: DiagramCell[] = [];
    for (let node: DiagramCell | undefined = cell; node && !origins.has(node); node = byId.get(node.parentId ?? '')) {
      origins.set(node, null);
      chain.push(node);
    }
    for (const node of chain.reverse()) {
      const parent = byId.get(node.parentId ?? '');
      const base = parent ? origins.get(parent) : { x: 0, y: 0 };
      if (!base || parent?.kind === 'edge') continue;
      const g = node.geometry;
      if (!g) {
        origins.set(node, base);
        continue;
      }
      const pg = parent?.geometry;
      let x = g.relative ? g.x * (pg?.width ?? 0) + (g.offset?.x ?? 0) : g.x;
      let y = g.relative ? g.y * (pg?.height ?? 0) + (g.offset?.y ?? 0) : g.y;
      const rotation = Number(parent?.styleMap.rotation);
      if (g.relative && pg && Number.isFinite(rotation) && rotation !== 0) {
        const angle = rotation * Math.PI / 180;
        const dx = x - pg.width / 2;
        const dy = y - pg.height / 2;
        x = pg.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
        y = pg.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
      }
      origins.set(node, { x: base.x + x, y: base.y + y });
    }
    return origins.get(cell);
  };
  return (id: string): Point | null => {
    const cell = byId.get(id);
    if (cell?.kind !== 'vertex' || !cell.geometry) return null;
    const p = origin(cell);
    return p ? { x: p.x + cell.geometry.width / 2, y: p.y + cell.geometry.height / 2 } : null;
  };
}

/**
 * Two read-only canvases, old and new, with changed shapes outlined and a list of the changes in
 * words. Both canvases pan and zoom together. Nothing is written to either file.
 */
export function DiagramDiff(props: DiagramDiffProps): JSX.Element {
  const settings = props.app.settings;
  const [loaded, setLoaded] = createSignal<Loaded | null>(null);
  const [hideLayout, setHideLayout] = createSignal<boolean>(settings.data(HIDE_LAYOUT_KEY, true));
  const [pageKey, setPageKey] = createSignal<string | null>(null);
  const [active, setActive] = createSignal<string | null>(null);
  const [hovered, setHovered] = createSignal<string | null>(null);
  const [showMoves, setShowMoves] = createSignal(false);
  const [newView, setNewView] = createSignal<FrameEvents['view']>();
  const [shownNewPage, setShownNewPage] = createSignal<number | null>(null);
  const arrowId = createUniqueId();
  const [notice, setNotice] = createSignal('');
  let root!: HTMLDivElement;
  let list!: HTMLDivElement;
  const stages: Record<Side, HTMLDivElement | undefined> = { old: undefined, new: undefined };
  const engines: Partial<Record<Side, EngineFrame>> = {};
  const [ready, setReady] = createSignal(0);

  onMount(() => {
    void Promise.all([props.readOld(), props.readNew()]).then(
      ([a, b]) => setLoaded(load(a, b)),
      (e: unknown) => setLoaded({ ok: false, reason: `Could not read the two versions: ${e instanceof Error ? e.message : String(e)}` }),
    );
  });

  const diff = createMemo(() => {
    const l = loaded();
    return l?.ok ? l.diff : null;
  });
  const visible = createMemo(() => {
    const d = diff();
    return d ? filterLayout(d, hideLayout()) : { pages: [] as PageDiff[], hidden: 0 };
  });
  const page = createMemo(() => visible().pages.find((p) => p.key === pageKey()) ?? visible().pages[0] ?? null);
  const currentPageKey = createMemo(() => page()?.key);
  createEffect(on(currentPageKey, () => {
    setActive(null);
    setHovered(null);
  }));
  const moves = createMemo(() => {
    const l = loaded();
    const p = diff()?.pages.find((entry) => entry.key === currentPageKey());
    if (!l?.ok || !p || p.oldIndex === null || p.newIndex === null) return [];
    const moved = p.cells.filter((cell) => cell.changes.some((change) => change.type === 'moved'));
    if (!moved.length) return [];
    const oldCenter = shapeCenters(l.oldDoc.pages[p.oldIndex].cells);
    const newCenter = shapeCenters(l.newDoc.pages[p.newIndex].cells);
    return moved.flatMap(({ cellId }) => {
      const from = oldCenter(cellId);
      const to = newCenter(cellId);
      return from && to && (from.x !== to.x || from.y !== to.y) ? [{ cellId, from, to }] : [];
    });
  });
  const visibleMoves = createMemo(() => {
    if (showMoves()) return moves();
    const ids = new Set(page()?.cells.filter((cell) => cell.cellId === active() || cell.cellId === hovered()).map((cell) => cell.cellId));
    return moves().filter((move) => ids.has(move.cellId));
  });
  /** Every visible change in order, across pages, for F7. */
  const order = createMemo(() => visible().pages.flatMap((p) => p.cells.map((c) => ({ page: p.key, cell: c.cellId }))));
  const hiddenOnPage = createMemo(() => {
    const d = diff();
    const p = page();
    if (!d || !p) return 0;
    const all = d.pages.find((q) => q.key === p.key)?.cells.length ?? 0;
    return all - p.cells.length;
  });
  const total = createMemo(() => order().length);
  const position = createMemo(() => order().findIndex((o) => o.page === page()?.key && o.cell === active()));

  const toggleLayout = () => {
    const next = !hideLayout();
    setHideLayout(next);
    settings.setData(HIDE_LAYOUT_KEY, next);
  };

  // ---- canvases

  const colors = () => {
    const probe = (css: string) => {
      const s = document.createElement('span');
      s.style.color = css;
      root.appendChild(s);
      const c = getComputedStyle(s).color;
      s.remove();
      return c;
    };
    return { added: probe('var(--color-green)'), removed: probe('var(--color-red)'), changed: probe('var(--color-yellow)') };
  };

  /**
   * Locks pan and zoom: a view change on one side is applied to the other. The view events the
   * applied change causes are ignored for a moment, so the two sides never echo each other.
   */
  const quietUntil: Record<Side, number> = { old: 0, new: 0 };
  const follow = (from: Side, v: { scale: number; tx: number; ty: number; sx: number; sy: number }) => {
    if (performance.now() < quietUntil[from]) return;
    const to: Side = from === 'old' ? 'new' : 'old';
    const other = engines[to];
    if (!other) return;
    quietUntil[to] = performance.now() + 150;
    void other.call('setView', v.scale, v.tx, v.ty, v.sx, v.sy).then(() => (quietUntil[to] = performance.now() + 100));
  };

  const startEngines = (l: Extract<Loaded, { ok: true }>) => {
    for (const side of ['old', 'new'] as const) {
      const host = stages[side];
      if (!host) continue;
      const e = new EngineFrame(host, { title: side === 'old' ? `Diagram, ${props.oldLabel}` : `Diagram, ${props.newLabel}`, className: 'dg-frame dgd-frame' });
      engines[side] = e;
      e.on('view', (v) => {
        if (side === 'new') setNewView(v);
        follow(side, v);
      });
      e.on('selection', (s) => {
        const id = s.ids[0];
        if (id && page()?.cells.some((c) => c.cellId === id)) setActive(id);
      });
      void e.ready.then(async () => {
        await e.call('setTheme', readFrameTheme(host));
        await e.call('load', side === 'old' ? l.oldText : l.newText, { readOnly: true });
        setReady((n) => n + 1);
      });
    }
  };

  createEffect(on(loaded, (l) => {
    if (l?.ok) queueMicrotask(() => startEngines(l));
  }));

  /** Shows the selected page on each side and draws its marks. */
  createEffect(on([page, ready, hideLayout], ([p, n]) => {
    if (!p || n < 2) return;
    let current = true;
    onCleanup(() => { current = false; });
    const c = colors();
    for (const side of ['old', 'new'] as const) {
      const e = engines[side];
      const index = side === 'old' ? p.oldIndex : p.newIndex;
      if (!e || index === null) continue;
      const marks: Mark[] = [];
      for (const cell of p.cells) {
        if (cell.status === 'added' && side === 'old') continue;
        if (cell.status === 'removed' && side === 'new') continue;
        marks.push({ id: cell.cellId, kind: cell.status, color: c[cell.status] });
      }
      void (async () => {
        const cur = await e.call('pages');
        if (!current) return;
        if (cur.current !== index) await e.call('page', 'select', index);
        if (!current) return;
        await e.call('marks', marks);
        if (side !== 'new' || !current) return;
        await e.call('zoom', 'fit');
        const view = await e.call('view');
        if (current) {
          setNewView(view);
          setShownNewPage(index);
        }
      })();
    }
  }));

  const select = (cell: CellDiff) => {
    setActive(cell.cellId);
    setNotice('');
    const p = page();
    if (!p) return;
    for (const side of ['old', 'new'] as const) {
      const index = side === 'old' ? p.oldIndex : p.newIndex;
      const e = engines[side];
      if (!e || index === null) continue;
      if ((cell.status === 'added' && side === 'old') || (cell.status === 'removed' && side === 'new')) continue;
      void e.call('reveal', cell.cellId, { index }).then((r) => {
        if (r.status === 'collapsed') setNotice(`Inside the collapsed group ${r.group}`);
        else if (r.status === 'hidden-layer') setNotice(`On the hidden layer ${r.layer}`);
      });
    }
    list.querySelector<HTMLElement>(`[data-cell="${CSS.escape(cell.cellId)}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const step = (dir: 1 | -1) => {
    const all = order();
    if (!all.length) return;
    const i = position();
    const next = all[(i < 0 ? (dir === 1 ? 0 : all.length - 1) : (i + dir + all.length) % all.length)];
    setPageKey(next.page);
    queueMicrotask(() => {
      const cell = page()?.cells.find((c) => c.cellId === next.cell);
      if (cell) select(cell);
    });
  };

  if (props.registerNav) onCleanup(props.registerNav({ change: step }));
  onCleanup(() => {
    for (const e of Object.values(engines)) e?.dispose();
  });

  const onListKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    const cells = page()?.cells ?? [];
    const i = cells.findIndex((c) => c.cellId === active());
    const next = cells[Math.max(0, Math.min(cells.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)))];
    if (next) select(next);
  };

  const pageCount = (p: PageDiff) => p.cells.length;
  const pageName = (p: PageDiff) => p.newName ?? p.oldName ?? 'Page';
  const sideMissing = (side: Side) => {
    const p = page();
    return !!p && (side === 'old' ? p.oldIndex === null : p.newIndex === null);
  };

  return (
    <div class="dgd" ref={root} data-testid="diagram-diff">
      <div class="dgd-sides">
        <span class="dgd-sides-label">Comparing</span>
        <span class="dgd-side dgd-side-old">{props.oldLabel}</span>
        <span class="dgd-sides-arrow" aria-hidden="true">→</span>
        <span class="dgd-side dgd-side-new">{props.newLabel}</span>
        <span class="dgd-fill" />
        <Show when={props.onShowXml}>
          <button type="button" class="dgd-btn" onClick={() => props.onShowXml?.()}>
            Show XML
          </button>
        </Show>
      </div>
      <Show when={loaded()} fallback={<div class="dgd-empty">Reading both versions...</div>}>
        {(l) => (
          <Show
            when={l().ok}
            fallback={
              <div class="dgd-fallback" role="status">
                <p>{(l() as { reason: string }).reason}</p>
                <Show when={props.onShowXml}>
                  <button type="button" class="dgd-btn is-primary" onClick={() => props.onShowXml?.()}>
                    Show the text diff
                  </button>
                </Show>
              </div>
            }
          >
            <div class="dgd-toolbar" role="toolbar" aria-label="Diagram diff">
              <div class="dgd-pages" role="tablist">
                <For each={visible().pages}>
                  {(p) => (
                    <button
                      type="button"
                      role="tab"
                      class="dgd-page"
                      classList={{ 'is-active': page()?.key === p.key, 'is-added': p.status === 'added', 'is-removed': p.status === 'removed' }}
                      aria-selected={page()?.key === p.key}
                      onClick={() => setPageKey(p.key)}
                    >
                      <span class="dgd-page-name">{pageName(p)}</span>
                      <span class="dgd-page-count" data-testid="diagram-diff-page-count">{pageCount(p)}</span>
                    </button>
                  )}
                </For>
              </div>
              <span class="dgd-fill" />
              <label class="dgd-toggle">
                <input type="checkbox" checked={showMoves()} onChange={(ev) => setShowMoves(ev.currentTarget.checked)} />
                Show moves
              </label>
              <label class="dgd-toggle">
                <input type="checkbox" checked={hideLayout()} onChange={toggleLayout} />
                Hide layout changes
              </label>
              <Show when={hideLayout() && visible().hidden > 0}>
                <span class="dgd-hidden" data-testid="diagram-diff-hidden">{`${visible().hidden} layout ${visible().hidden === 1 ? 'change' : 'changes'} hidden`}</span>
              </Show>
              <span class="dgd-pos">{total() ? (position() >= 0 ? `Change ${position() + 1} of ${total()}` : `${total()} ${total() === 1 ? 'change' : 'changes'}`) : ''}</span>
              <button type="button" class="dgd-icon" aria-label="Previous change" title="Previous change (Shift+F7)" onClick={() => step(-1)} disabled={!total()}>
                ↑
              </button>
              <button type="button" class="dgd-icon" aria-label="Next change" title="Next change (F7)" onClick={() => step(1)} disabled={!total()}>
                ↓
              </button>
              <button type="button" class="dgd-btn" onClick={() => void engines.new?.call('zoom', 'fit')}>
                Fit
              </button>
            </div>
            <Show when={page()?.replacedCopies}>
              <div class="dgd-note">Some shapes appear to have been replaced with copies, so they show as removed and added.</div>
            </Show>
            <Show when={notice()}>
              <div class="dgd-note" role="status">
                {notice()}
              </div>
            </Show>
            <div class="dgd-body">
              <div class="dgd-canvases">
                <div class="dgd-canvas">
                  <div class="dgd-canvas-label">{props.oldLabel}</div>
                  <div class="dgd-stage" ref={(el) => (stages.old = el)} data-side="old" />
                  <Show when={sideMissing('old')}>
                    <div class="dgd-missing">This page is not in this version</div>
                  </Show>
                </div>
                <div class="dgd-canvas">
                  <div class="dgd-canvas-label">{props.newLabel}</div>
                  <div class="dgd-stage" ref={(el) => (stages.new = el)} data-side="new">
                    <Show when={shownNewPage() === page()?.newIndex && visibleMoves().length > 0 && newView()}>
                      {(view) => (
                        <svg class="dgd-moves" aria-hidden="true">
                          <defs>
                            <marker id={arrowId} markerWidth="7" markerHeight="7" refX="7" refY="3.5" orient="auto">
                              <path d="M 0 0 L 7 3.5 L 0 7 Z" />
                            </marker>
                          </defs>
                          <For each={visibleMoves()}>
                            {({ from, to }) => (
                              <line
                                x1={(from.x + view().tx) * view().scale - view().sx}
                                y1={(from.y + view().ty) * view().scale - view().sy}
                                x2={(to.x + view().tx) * view().scale - view().sx}
                                y2={(to.y + view().ty) * view().scale - view().sy}
                                marker-end={`url(#${arrowId})`}
                              />
                            )}
                          </For>
                        </svg>
                      )}
                    </Show>
                  </div>
                  <Show when={sideMissing('new')}>
                    <div class="dgd-missing">This page is not in this version</div>
                  </Show>
                </div>
              </div>
              <div class="dgd-list" ref={list} tabIndex={0} onKeyDown={onListKey} role="listbox" aria-label="Changes">
                <Show
                  when={page()?.cells.length}
                  fallback={
                    <div class="dgd-empty">
                      No differences in this diagram
                      <Show when={hiddenOnPage() > 0}>{`, ${hiddenOnPage()} layout ${hiddenOnPage() === 1 ? 'change' : 'changes'} hidden`}</Show>
                    </div>
                  }
                >
                  <For each={page()?.cells ?? []}>
                    {(cell) => (
                      <div
                        class={`dgd-row is-${cell.status}`}
                        classList={{ 'is-active': active() === cell.cellId }}
                        role="option"
                        aria-selected={active() === cell.cellId}
                        data-cell={cell.cellId}
                        onClick={() => select(cell)}
                        onMouseEnter={() => setHovered(cell.cellId)}
                        onMouseLeave={() => setHovered(null)}
                      >
                        <span class="dgd-sign" aria-hidden="true">
                          {SIGN[cell.status]}
                        </span>
                        <div class="dgd-row-text">
                          <div class="dgd-row-title">{describeCell(cell)}</div>
                          <For each={cell.status === 'changed' ? cell.changes : []}>{(ch) => <div class="dgd-row-change">{describeChange(ch)}</div>}</For>
                        </div>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </div>
          </Show>
        )}
      </Show>
    </div>
  );
}
