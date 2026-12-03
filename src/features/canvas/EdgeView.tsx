import { createMemo, Show, type Accessor } from 'solid-js';
import type { CanvasController } from './controller';
import { anchor, arrowHead, autoSides, edgeGeometry, type EdgeGeometry } from './geometry';
import { colorCss, type CanvasEdge, type CanvasNode } from './model';

export interface EdgeInfo {
  edge: CanvasEdge;
  geo: EdgeGeometry;
}

/**
 * Geometry of visible edges, reusing the previous result for edges whose endpoints did not change,
 * so dragging one card only rewrites the paths attached to it.
 */
export function createEdgeGeometry(c: CanvasController): Accessor<Map<string, EdgeInfo>> {
  let cache = new Map<string, { e: CanvasEdge; a: CanvasNode; b: CanvasNode; info: EdgeInfo }>();
  return createMemo(() => {
    const by = c.byId();
    const edges = c.edgeById();
    const next = new Map<string, { e: CanvasEdge; a: CanvasNode; b: CanvasNode; info: EdgeInfo }>();
    const out = new Map<string, EdgeInfo>();
    for (const id of c.visibleEdges()) {
      const e = edges.get(id);
      if (!e) continue;
      const a = by.get(e.fromNode);
      const b = by.get(e.toNode);
      if (!a || !b) continue;
      const prev = cache.get(id);
      let info: EdgeInfo;
      if (prev && prev.e === e && prev.a === a && prev.b === b) info = prev.info;
      else {
        const [fs, ts] = autoSides(a, b);
        const from = e.fromSide ?? fs;
        const to = e.toSide ?? ts;
        info = { edge: e, geo: edgeGeometry(anchor(a, from), from, anchor(b, to), to) };
      }
      next.set(id, { e, a, b, info });
      out.set(id, info);
    }
    cache = next;
    return out;
  });
}

export function EdgeView(props: { c: CanvasController; id: string; geo: Accessor<Map<string, EdgeInfo>>; inv: Accessor<number> }) {
  const info = createMemo(() => props.geo().get(props.id));
  const selected = createMemo(() => props.c.selectedEdge() === props.id);
  return (
    <Show when={info()}>
      {(i) => {
        const color = () => colorCss(i().edge.color);
        return (
          <g class="cv-edge" data-edge-id={props.id} classList={{ 'is-selected': selected(), 'has-color': !!color() }} style={{ '--cv-c': color() }}>
            <path class="cv-edge-hit" d={i().geo.d} style={{ 'stroke-width': `${Math.max(14, 18 * props.inv())}px` }} />
            <path class="cv-edge-line" d={i().geo.d} />
            <Show when={(i().edge.toEnd ?? 'arrow') === 'arrow'}>
              <polygon class="cv-edge-arrow" points={arrowHead(i().geo.p2, i().geo.endDir)} />
            </Show>
            <Show when={i().edge.fromEnd === 'arrow'}>
              <polygon class="cv-edge-arrow" points={arrowHead(i().geo.p1, i().geo.startDir)} />
            </Show>
            <Show when={selected()}>
              <circle class="cv-edge-end" data-edge-end="from" cx={i().geo.p1.x} cy={i().geo.p1.y} r={6 * props.inv()} />
              <circle class="cv-edge-end" data-edge-end="to" cx={i().geo.p2.x} cy={i().geo.p2.y} r={6 * props.inv()} />
            </Show>
          </g>
        );
      }}
    </Show>
  );
}

export function EdgeLabel(props: { c: CanvasController; id: string; geo: Accessor<Map<string, EdgeInfo>>; onDone: () => void }) {
  const info = createMemo(() => props.geo().get(props.id));
  const editing = createMemo(() => props.c.editing() === `edge:${props.id}`);
  const finish = (v: string | null) => {
    if (v !== null) props.c.updateEdge(props.id, { label: v || undefined });
    props.c.setEditing(null);
    props.onDone();
  };
  return (
    <Show when={info() && (info()!.edge.label || editing())}>
      <div
        class="cv-edge-label"
        data-edge-id={props.id}
        classList={{ 'is-selected': props.c.selectedEdge() === props.id, 'has-color': !!colorCss(info()!.edge.color) }}
        style={{ transform: `translate(${info()!.geo.mid.x}px, ${info()!.geo.mid.y}px) translate(-50%, -50%)`, '--cv-c': colorCss(info()!.edge.color) }}
      >
        <Show when={editing()} fallback={<span>{info()!.edge.label}</span>}>
          <input
            class="cv-edge-input"
            value={info()!.edge.label ?? ''}
            size={Math.max(6, (info()!.edge.label ?? '').length + 1)}
            ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
            onInput={(e) => (e.currentTarget.size = Math.max(6, e.currentTarget.value.length + 1))}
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
    </Show>
  );
}
