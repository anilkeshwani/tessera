import { For } from 'solid-js';
import type { GraphRow } from './layoutGraph';

export const LANE_WIDTH = 14;
export const MAX_DRAWN_LANES = 10;
const NODE_RADIUS = 4;

const cx = (lane: number) => Math.min(lane, MAX_DRAWN_LANES - 1) * LANE_WIDTH + LANE_WIDTH / 2;

export function graphWidth(lanes: number): number {
  return Math.min(Math.max(lanes, 1), MAX_DRAWN_LANES) * LANE_WIDTH + 2;
}

/** One row of the commit graph as SVG: lines for the lanes that cross or touch the row, then the node. */
export function GraphCell(props: { row: GraphRow; height: number; width: number; head: boolean }) {
  const mid = () => props.height / 2;
  const x = () => cx(props.row.lane);
  const path = (edge: GraphRow['edges'][number]) => {
    const a = cx(edge.lane);
    const n = x();
    const m = mid();
    const h = props.height;
    if (edge.kind === 'pass') return `M${a} 0V${h}`;
    if (edge.kind === 'in') return a === n ? `M${a} 0V${m}` : `M${a} 0C${a} ${m * 0.9} ${n} ${m * 0.1} ${n} ${m}`;
    return a === n ? `M${n} ${m}V${h}` : `M${n} ${m}C${n} ${m + m * 0.9} ${a} ${m + m * 0.1} ${a} ${h}`;
  };
  return (
    <svg class="gh-graph" width={props.width} height={props.height} viewBox={`0 0 ${props.width} ${props.height}`} aria-hidden="true">
      <For each={props.row.edges}>{(edge) => <path class={`gh-lane gh-c${edge.color}`} d={path(edge)} />}</For>
      <circle
        class={`gh-node gh-c${props.row.color}`}
        classList={{ 'is-merge': props.row.merge, 'is-head': props.head }}
        cx={x()}
        cy={mid()}
        r={props.row.merge ? NODE_RADIUS - 1 : NODE_RADIUS}
      />
    </svg>
  );
}
