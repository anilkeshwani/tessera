/**
 * Pure graph construction and filtering. No DOM, no App: the view feeds it plain data so it can
 * be unit tested and benchmarked in Node.
 */

import { isDiagramPath } from '@/core/metadata/sourceFormat';

export const NodeKind = { Note: 0, Attachment: 1, Unresolved: 2, Tag: 3, Diagram: 4 } as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export interface GraphFile {
  path: string;
  /** Lowercase extension without the dot. */
  ext: string;
  ctime: number;
}

export interface GraphSource {
  displayTitle?: (path: string) => string;
  files: Iterable<GraphFile>;
  resolvedLinks: ReadonlyMap<string, ReadonlyMap<string, number>>;
  unresolvedLinks: ReadonlyMap<string, ReadonlyMap<string, number>>;
  folderNotes?: ReadonlyMap<string, string>;
  /** Tags of a note with the leading "#". Only called when tags are shown. */
  tagsOf?: (path: string) => readonly string[];
  /** Typed links: source path -> target node id (vault path, or "?name" lowercased when unresolved) -> type. */
  typedLinks?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export interface GraphFilter {
  showTags: boolean;
  showAttachments: boolean;
  /** Canvases appear with their card links; absent means shown. */
  showCanvases?: boolean;
  showDiagrams?: boolean;
  existingOnly: boolean;
  showOrphans: boolean;
  /** Path prefixes to leave out (settings.files.excluded). */
  excluded?: readonly string[];
  /** Search filter: notes and attachments for which this returns false are hidden. */
  match?: ((path: string) => boolean) | null;
}

export interface GraphModel {
  /** Stable node ids: the vault path, "#tag" for tags, "?target" for unresolved links. */
  ids: string[];
  labels: string[];
  kinds: Uint8Array;
  ctimes: Float64Array;
  /** Directed links as [source, target] index pairs. */
  links: Uint32Array;
  linkCount: number;
  /** Incoming plus outgoing link count. */
  degree: Uint32Array;
  index: Map<string, number>;
  /** Per link: 0 when untyped, else 1 + its index in `typeNames`. Absent when no link is typed. */
  linkTypes?: Uint8Array;
  /** Link type names, sorted. */
  typeNames?: string[];
}

/** Link types beyond this many (by name order) draw as untyped. */
export const MAX_LINK_TYPES = 31;

const NOTE_EXTS = new Set(['md', 'markdown', 'canvas', 'base', 'drawio', 'dio', 'drawio.xml']);

export function isNoteExt(ext: string): boolean {
  return NOTE_EXTS.has(ext);
}

function labelOf(path: string): string {
  const slash = path.lastIndexOf('/');
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return /\.(md|markdown)$/i.test(name) ? name.replace(/\.(md|markdown)$/i, '') : name;
}

function excludedBy(prefixes: readonly string[] | undefined): (p: string) => boolean {
  if (!prefixes || prefixes.length === 0) return () => false;
  const list = prefixes.map((p) => p.replace(/\/+$/, '')).filter(Boolean);
  return (p) => list.some((x) => p === x || p.startsWith(x + '/'));
}

/** Growable builder so the hot loop allocates little. */
class Builder {
  ids: string[] = [];
  labels: string[] = [];
  kinds: number[] = [];
  ctimes: number[] = [];
  index = new Map<string, number>();
  links: number[] = [];
  private seen = new Set<number>();

  add(id: string, label: string, kind: NodeKind, ctime: number): number {
    let i = this.index.get(id);
    if (i !== undefined) return i;
    i = this.ids.length;
    this.index.set(id, i);
    this.ids.push(id);
    this.labels.push(label);
    this.kinds.push(kind);
    this.ctimes.push(ctime);
    return i;
  }

  link(a: number, b: number): void {
    if (a === b) return;
    // Pair key fits in a double exactly for up to ~94 million nodes.
    const key = a * 0x4000000 + b;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.links.push(a, b);
  }

  finish(): GraphModel {
    const n = this.ids.length;
    const links = Uint32Array.from(this.links);
    const degree = new Uint32Array(n);
    for (let i = 0; i < links.length; i++) degree[links[i]]++;
    return {
      ids: this.ids,
      labels: this.labels,
      kinds: Uint8Array.from(this.kinds),
      ctimes: Float64Array.from(this.ctimes),
      links,
      linkCount: links.length / 2,
      degree,
      index: this.index,
    };
  }
}

/** Builds the global graph for the given filter. */
export function buildGraph(src: GraphSource, filter: GraphFilter): GraphModel {
  const isExcluded = excludedBy(filter.excluded);
  const match = filter.match ?? null;
  const b = new Builder();
  const fileInfo = new Map<string, GraphFile>();
  const attachments: GraphFile[] = [];

  for (const f of src.files) {
    if (isExcluded(f.path)) continue;
    fileInfo.set(f.path, f);
    const diagram = isDiagramPath(f.path);
    if (diagram || isNoteExt(f.ext)) {
      if (match && !match(f.path)) continue;
      if (f.ext === 'canvas' && filter.showCanvases === false) continue;
      if (diagram && filter.showDiagrams === false) continue;
      b.add(f.path, src.displayTitle?.(f.path) ?? labelOf(f.path), diagram ? NodeKind.Diagram : NodeKind.Note, f.ctime);
    } else if (filter.showAttachments) {
      attachments.push(f);
    }
  }
  if (filter.showAttachments) {
    for (const f of attachments) if (!match || match(f.path)) b.add(f.path, labelOf(f.path), NodeKind.Attachment, f.ctime);
  }

  for (const [source, targets] of src.resolvedLinks) {
    const s = b.index.get(source);
    if (s === undefined) continue;
    for (const target of targets.keys()) {
      const t = b.index.get(src.folderNotes?.get(target) ?? target);
      if (t !== undefined) b.link(s, t);
    }
  }

  if (!filter.existingOnly) {
    for (const [source, targets] of src.unresolvedLinks) {
      const s = b.index.get(source);
      if (s === undefined) continue;
      const ctime = b.ctimes[s];
      for (const target of targets.keys()) {
        const key = target.toLowerCase();
        const t = b.add(`?${key}`, target, NodeKind.Unresolved, ctime);
        b.link(s, t);
      }
    }
  }

  if (filter.showTags && src.tagsOf) {
    const noteCount = b.ids.length;
    for (let i = 0; i < noteCount; i++) {
      if (b.kinds[i] !== NodeKind.Note) continue;
      for (const tag of src.tagsOf(b.ids[i])) {
        const key = tag.toLowerCase();
        const t = b.add(key, tag, NodeKind.Tag, b.ctimes[i]);
        b.link(i, t);
      }
    }
  }

  const model = b.finish();
  if (src.typedLinks && src.typedLinks.size) assignLinkTypes(model, src.typedLinks);
  return filter.showOrphans ? model : dropOrphans(model);
}

function assignLinkTypes(m: GraphModel, typed: ReadonlyMap<string, ReadonlyMap<string, string>>): void {
  const names = new Set<string>();
  for (const targets of typed.values()) for (const t of targets.values()) names.add(t);
  const typeNames = [...names].sort().slice(0, MAX_LINK_TYPES);
  const code = new Map(typeNames.map((t, i) => [t, i + 1]));
  const types = new Uint8Array(m.linkCount);
  let any = false;
  for (let k = 0; k < m.linkCount; k++) {
    const targets = typed.get(m.ids[m.links[k * 2]]);
    if (!targets) continue;
    const t = targets.get(m.ids[m.links[k * 2 + 1]]);
    const c = t === undefined ? 0 : (code.get(t) ?? 0);
    if (c) {
      types[k] = c;
      any = true;
    }
  }
  if (!any) return;
  m.linkTypes = types;
  m.typeNames = typeNames;
}

/** Number of links of each type, indexed like `typeNames`. */
export function linkTypeCounts(m: GraphModel): number[] {
  const out = new Array<number>(m.typeNames?.length ?? 0).fill(0);
  const t = m.linkTypes;
  if (t) for (let k = 0; k < t.length; k++) if (t[k]) out[t[k] - 1]++;
  return out;
}

/** Keeps the nodes where `keep[i]` is non-zero and the links between them, renumbering indices. */
export function subgraph(m: GraphModel, keep: Uint8Array): GraphModel {
  const n = m.ids.length;
  const remap = new Int32Array(n).fill(-1);
  const ids: string[] = [];
  const labels: string[] = [];
  const kinds: number[] = [];
  const ctimes: number[] = [];
  const index = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    remap[i] = ids.length;
    index.set(m.ids[i], ids.length);
    ids.push(m.ids[i]);
    labels.push(m.labels[i]);
    kinds.push(m.kinds[i]);
    ctimes.push(m.ctimes[i]);
  }
  const links: number[] = [];
  const types: number[] = [];
  for (let k = 0; k < m.links.length; k += 2) {
    const a = remap[m.links[k]];
    const c = remap[m.links[k + 1]];
    if (a >= 0 && c >= 0) {
      links.push(a, c);
      if (m.linkTypes) types.push(m.linkTypes[k >> 1]);
    }
  }
  const linkArr = Uint32Array.from(links);
  const degree = new Uint32Array(ids.length);
  for (let i = 0; i < linkArr.length; i++) degree[linkArr[i]]++;
  return withTypes({
    ids, labels, index, links: linkArr, linkCount: linkArr.length / 2, degree,
    kinds: Uint8Array.from(kinds), ctimes: Float64Array.from(ctimes),
  }, m.typeNames, types);
}

/** Attaches per-link types when any link of the subset is typed. */
function withTypes(m: GraphModel, typeNames: string[] | undefined, types: number[]): GraphModel {
  if (!typeNames || !types.some((t) => t > 0)) return m;
  m.linkTypes = Uint8Array.from(types);
  m.typeNames = typeNames;
  return m;
}

export function dropOrphans(m: GraphModel): GraphModel {
  const keep = new Uint8Array(m.ids.length);
  let all = true;
  for (let i = 0; i < keep.length; i++) {
    keep[i] = m.degree[i] > 0 ? 1 : 0;
    if (!keep[i]) all = false;
  }
  return all ? m : subgraph(m, keep);
}

export interface LocalOptions {
  depth: number;
  incoming: boolean;
  outgoing: boolean;
  /** Also show links between nodes at the same distance from the center. */
  neighborLinks: boolean;
}

/**
 * The neighborhood of `center` up to `depth` hops, following outgoing and/or incoming links.
 * Returns null when the center is not in the model.
 */
export function localGraph(m: GraphModel, center: string, opts: LocalOptions): GraphModel | null {
  const c = m.index.get(center);
  if (c === undefined) return null;
  const n = m.ids.length;
  // CSR adjacency, built once per call: O(nodes + links).
  const outStart = new Uint32Array(n + 1);
  const inStart = new Uint32Array(n + 1);
  for (let k = 0; k < m.links.length; k += 2) {
    outStart[m.links[k] + 1]++;
    inStart[m.links[k + 1] + 1]++;
  }
  for (let i = 0; i < n; i++) {
    outStart[i + 1] += outStart[i];
    inStart[i + 1] += inStart[i];
  }
  const outAdj = new Uint32Array(m.linkCount);
  const inAdj = new Uint32Array(m.linkCount);
  const oFill = outStart.slice(0, n);
  const iFill = inStart.slice(0, n);
  for (let k = 0; k < m.links.length; k += 2) {
    const a = m.links[k];
    const b = m.links[k + 1];
    outAdj[oFill[a]++] = b;
    inAdj[iFill[b]++] = a;
  }

  const dist = new Int32Array(n).fill(-1);
  dist[c] = 0;
  let frontier = [c];
  for (let d = 1; d <= opts.depth && frontier.length; d++) {
    const next: number[] = [];
    for (const v of frontier) {
      if (opts.outgoing) {
        for (let k = outStart[v]; k < outStart[v + 1]; k++) {
          const w = outAdj[k];
          if (dist[w] < 0) {
            dist[w] = d;
            next.push(w);
          }
        }
      }
      if (opts.incoming) {
        for (let k = inStart[v]; k < inStart[v + 1]; k++) {
          const w = inAdj[k];
          if (dist[w] < 0) {
            dist[w] = d;
            next.push(w);
          }
        }
      }
    }
    frontier = next;
  }
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) keep[i] = dist[i] >= 0 ? 1 : 0;
  const sub = subgraph(m, keep);
  if (opts.neighborLinks) return sub;
  // Without neighbor links, keep only links that step one hop away from the center.
  const subDist = new Int32Array(sub.ids.length);
  for (let i = 0; i < sub.ids.length; i++) subDist[i] = dist[m.index.get(sub.ids[i])!];
  const links: number[] = [];
  const types: number[] = [];
  for (let k = 0; k < sub.links.length; k += 2) {
    const a = sub.links[k];
    const b = sub.links[k + 1];
    if (Math.abs(subDist[a] - subDist[b]) === 1) {
      links.push(a, b);
      if (sub.linkTypes) types.push(sub.linkTypes[k >> 1]);
    }
  }
  const linkArr = Uint32Array.from(links);
  const degree = new Uint32Array(sub.ids.length);
  for (let i = 0; i < linkArr.length; i++) degree[linkArr[i]]++;
  const { linkTypes: _t, typeNames: _n, ...base } = sub;
  return withTypes({ ...base, links: linkArr, linkCount: linkArr.length / 2, degree }, sub.typeNames, types);
}

/**
 * Node radius in world units, scaled by the user's size setting. It grows with the logarithm of
 * degree, so a hub with 1,000 links is about four times a leaf instead of twelve.
 */
export function nodeRadius(degree: number, sizeScale: number, base = 3, spread = 1.9): number {
  return (base + Math.log1p(degree) * spread) * sizeScale;
}

/** Each node's rank by degree in 0..1 (ties share their middle rank), so nearly equal counts still spread across the size range. */
export function degreeRanks(degree: ArrayLike<number>): Float32Array {
  const n = degree.length;
  const out = new Float32Array(n);
  if (n < 2) return out;
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => degree[a] - degree[b] || a - b);
  for (let lo = 0; lo < n; ) {
    let hi = lo;
    while (hi + 1 < n && degree[order[hi + 1]] === degree[order[lo]]) hi++;
    const mid = (lo + hi) / 2 / (n - 1);
    for (let k = lo; k <= hi; k++) out[order[k]] = mid;
    lo = hi + 1;
  }
  return out;
}

/** Case-insensitive substring match on the path, used when the search engine is unavailable. */
export function substringMatcher(query: string): ((path: string) => boolean) | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const words = q.split(/\s+/);
  return (p) => {
    const lp = p.toLowerCase();
    return words.every((w) => lp.includes(w));
  };
}
