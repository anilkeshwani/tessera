/**
 * Lane assignment for the commit graph. The input is a log in display order (children before
 * their parents). Each commit sits on a lane; a lane holds a line that waits for one parent hash.
 */

export interface GraphCommit {
  hash: string;
  parents: string[];
}

export interface GraphEdge {
  /** 'pass': a line that crosses the row. 'in': from the top of the row at `from` to the node. 'out': from the node to the bottom of the row at `to`. */
  kind: 'pass' | 'in' | 'out';
  /** Lane index at the row edge the line touches (the node's lane for the other end). */
  lane: number;
  /** Index into the color palette, stable for the life of a line. */
  color: number;
}

export interface GraphRow {
  hash: string;
  lane: number;
  color: number;
  edges: GraphEdge[];
  /** Lanes in use anywhere in this row, including the node: the drawn width in lanes. */
  width: number;
  merge: boolean;
}

/** What `layoutGraph` needs to continue after the last row of an earlier page. */
export interface GraphState {
  /** Per lane, the hash the line waits for, or null when the lane is free. */
  waiting: (string | null)[];
  colors: number[];
  nextColor: number;
}

export const emptyGraphState = (): GraphState => ({ waiting: [], colors: [], nextColor: 0 });

export interface GraphLayout {
  rows: GraphRow[];
  state: GraphState;
  /** The widest row, in lanes. */
  width: number;
}

export const GRAPH_PALETTE_SIZE = 8;

export function layoutGraph(commits: readonly GraphCommit[], prev?: GraphState): GraphLayout {
  const waiting = prev ? prev.waiting.slice() : [];
  const colors = prev ? prev.colors.slice() : [];
  let nextColor = prev ? prev.nextColor : 0;
  const rows: GraphRow[] = [];
  let widest = 0;

  const freeLane = () => {
    const i = waiting.indexOf(null);
    return i >= 0 ? i : waiting.length;
  };
  const newColor = () => nextColor++ % GRAPH_PALETTE_SIZE;

  for (const c of commits) {
    const edges: GraphEdge[] = [];
    const incoming: number[] = [];
    for (let i = 0; i < waiting.length; i++) if (waiting[i] === c.hash) incoming.push(i);
    let width = waiting.length;

    for (let i = 0; i < waiting.length; i++) {
      if (waiting[i] !== null && waiting[i] !== c.hash) edges.push({ kind: 'pass', lane: i, color: colors[i] });
    }

    let lane: number;
    let color: number;
    if (incoming.length) {
      lane = incoming[0];
      color = colors[lane];
      for (const i of incoming) {
        edges.push({ kind: 'in', lane: i, color: colors[i] });
        waiting[i] = null;
      }
    } else {
      lane = freeLane();
      color = newColor();
    }
    width = Math.max(width, lane + 1);

    const [first, ...rest] = c.parents;
    if (first !== undefined) {
      const existing = waiting.indexOf(first);
      if (existing >= 0 && existing !== lane) {
        edges.push({ kind: 'out', lane: existing, color: colors[existing] });
      } else {
        waiting[lane] = first;
        colors[lane] = color;
        edges.push({ kind: 'out', lane, color });
      }
    }
    for (const p of rest) {
      const existing = waiting.indexOf(p);
      if (existing >= 0) {
        edges.push({ kind: 'out', lane: existing, color: colors[existing] });
        continue;
      }
      const l = freeLane();
      const col = newColor();
      waiting[l] = p;
      colors[l] = col;
      edges.push({ kind: 'out', lane: l, color: col });
      width = Math.max(width, l + 1);
    }

    while (waiting.length && waiting[waiting.length - 1] === null) {
      waiting.pop();
      colors.pop();
    }
    widest = Math.max(widest, width);
    rows.push({ hash: c.hash, lane, color, edges, width, merge: c.parents.length > 1 });
  }

  return { rows, state: { waiting, colors, nextColor }, width: widest };
}
