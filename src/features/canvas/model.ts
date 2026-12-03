/**
 * JSON Canvas 1.0 document model. Nodes and edges stay the plain objects read from the file so
 * unknown keys survive a round trip; updates copy them with spread and never write defaults.
 */

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type EdgeEnd = 'none' | 'arrow';
export type BackgroundStyle = 'cover' | 'ratio' | 'repeat';

export interface NodeBase {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Preset "1" to "6" or a hex value such as "#ff0000". */
  color?: string;
  [key: string]: unknown;
}

export interface TextNode extends NodeBase { type: 'text'; text: string }
export interface FileNode extends NodeBase { type: 'file'; file: string; subpath?: string }
export interface LinkNode extends NodeBase { type: 'link'; url: string }
export interface GroupNode extends NodeBase { type: 'group'; label?: string; background?: string; backgroundStyle?: BackgroundStyle }

export type CanvasNode = NodeBase;

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: EdgeEnd;
  toEnd?: EdgeEnd;
  color?: string;
  label?: string;
  [key: string]: unknown;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

/** Everything needed to write the file back the way it was read. */
export interface CanvasFormat {
  /** Top-level object as read, including unknown keys and their order. */
  top: Record<string, unknown>;
  /** Indentation passed to JSON.stringify; undefined writes compact JSON. */
  indent: string | number | undefined;
  hadNodes: boolean;
  hadEdges: boolean;
  trailingNewline: boolean;
}

export interface ParsedCanvas extends CanvasData {
  format: CanvasFormat;
}

export const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

export function isText(n: CanvasNode): n is TextNode {
  return n.type === 'text';
}
export function isFile(n: CanvasNode): n is FileNode {
  return n.type === 'file';
}
export function isLink(n: CanvasNode): n is LinkNode {
  return n.type === 'link';
}
export function isGroup(n: CanvasNode): n is GroupNode {
  return n.type === 'group';
}

function detectIndent(text: string): string | number | undefined {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return text.trim() ? undefined : '\t';
  const ws = m[1];
  return ws[0] === '\t' ? '\t' : ws.length;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Parses a .canvas file. Throws on malformed JSON so the caller can refuse to overwrite it. */
export function parseCanvas(text: string): ParsedCanvas {
  const trimmed = text.trim();
  const raw: unknown = trimmed ? JSON.parse(trimmed) : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A canvas file must contain a JSON object');
  const top = raw as Record<string, unknown>;
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  if (Array.isArray(top.nodes)) {
    for (const n of top.nodes) {
      if (!n || typeof n !== 'object') continue;
      const o = n as Record<string, unknown>;
      // Missing geometry gets a usable value in memory; the raw object keeps whatever the file had.
      if (typeof o.id !== 'string' || typeof o.type !== 'string') continue;
      if (typeof o.x !== 'number' || typeof o.y !== 'number' || typeof o.width !== 'number' || typeof o.height !== 'number') {
        nodes.push({ ...o, x: num(o.x, 0), y: num(o.y, 0), width: num(o.width, 250), height: num(o.height, 60) } as CanvasNode);
      } else nodes.push(o as CanvasNode);
    }
  }
  if (Array.isArray(top.edges)) {
    for (const e of top.edges) {
      if (!e || typeof e !== 'object') continue;
      const o = e as Record<string, unknown>;
      if (typeof o.id !== 'string' || typeof o.fromNode !== 'string' || typeof o.toNode !== 'string') continue;
      edges.push(o as CanvasEdge);
    }
  }
  return {
    nodes,
    edges,
    format: {
      top,
      indent: detectIndent(text),
      hadNodes: 'nodes' in top,
      hadEdges: 'edges' in top,
      trailingNewline: text.endsWith('\n'),
    },
  };
}

export function emptyFormat(): CanvasFormat {
  return { top: {}, indent: '\t', hadNodes: false, hadEdges: false, trailingNewline: false };
}

const GEOMETRY = ['x', 'y', 'width', 'height'] as const;

function roundNode(n: CanvasNode): CanvasNode {
  for (const k of GEOMETRY) {
    if (!Number.isInteger(n[k])) return { ...n, x: Math.round(n.x), y: Math.round(n.y), width: Math.round(n.width), height: Math.round(n.height) };
  }
  return n;
}

/** Writes the document, keeping unknown top-level keys, key order and indentation style. */
export function serializeCanvas(data: CanvasData, format: CanvasFormat = emptyFormat()): string {
  const out: Record<string, unknown> = {};
  const writeNodes = format.hadNodes || data.nodes.length > 0 || data.edges.length > 0;
  const writeEdges = format.hadEdges || data.edges.length > 0 || data.nodes.length > 0;
  for (const k of Object.keys(format.top)) {
    if (k === 'nodes') {
      if (writeNodes) out.nodes = data.nodes.map(roundNode);
    } else if (k === 'edges') {
      if (writeEdges) out.edges = data.edges;
    } else out[k] = format.top[k];
  }
  if (writeNodes && !('nodes' in out)) out.nodes = data.nodes.map(roundNode);
  if (writeEdges && !('edges' in out)) out.edges = data.edges;
  const text = JSON.stringify(out, null, format.indent);
  return format.trailingNewline ? `${text}\n` : text;
}

/** Random 16-hex-digit id, the shape most JSON Canvas writers use. */
export function newId(taken?: { has(id: string): boolean }): string {
  for (;;) {
    let s = '';
    for (let i = 0; i < 16; i++) s += Math.floor(Math.random() * 16).toString(16);
    if (!taken?.has(s)) return s;
  }
}

/** Removes `key` from a copy of `obj` (used to clear optional fields instead of writing undefined). */
export function without<T extends Record<string, unknown>>(obj: T, key: string): T {
  if (!(key in obj)) return obj;
  const copy = { ...obj };
  delete copy[key];
  return copy;
}

/** Copy of `obj` with `patch` applied; `undefined` values delete the key. */
export function patchObject<T extends Record<string, unknown>>(obj: T, patch: Partial<Record<string, unknown>>): T {
  let changed = false;
  const copy: Record<string, unknown> = { ...obj };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      if (k in copy) {
        delete copy[k];
        changed = true;
      }
    } else if (copy[k] !== v) {
      copy[k] = v;
      changed = true;
    }
  }
  return changed ? (copy as T) : obj;
}

export const PRESET_COLORS: { id: string; name: string; cssVar: string }[] = [
  { id: '1', name: 'Red', cssVar: '--color-red' },
  { id: '2', name: 'Orange', cssVar: '--color-orange' },
  { id: '3', name: 'Yellow', cssVar: '--color-yellow' },
  { id: '4', name: 'Green', cssVar: '--color-green' },
  { id: '5', name: 'Cyan', cssVar: '--color-cyan' },
  { id: '6', name: 'Purple', cssVar: '--color-purple' },
];

/** CSS color value for a canvasColor, or undefined when unset or invalid. */
export function colorCss(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const preset = PRESET_COLORS.find((p) => p.id === color);
  if (preset) return `var(${preset.cssVar})`;
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : undefined;
}

/**
 * The Markdown of one section of a note: "#Heading", "#Heading#Sub" or "#^blockid".
 * Returns the whole text when the subpath is empty or not found.
 */
export function extractSubpath(text: string, subpath: string | undefined): string {
  if (!subpath || subpath === '#') return text;
  const lines = text.split('\n');
  if (subpath.startsWith('#^')) {
    const id = subpath.slice(2);
    const re = new RegExp(`\\s\\^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
    const i = lines.findIndex((l) => re.test(l));
    if (i < 0) return text;
    let start = i;
    while (start > 0 && lines[start - 1].trim() !== '') start--;
    return lines.slice(start, i + 1).join('\n').replace(re, '');
  }
  const parts = subpath.split('#').filter(Boolean).map((p) => p.trim().toLowerCase());
  let from = 0;
  let to = lines.length;
  let level = 0;
  for (const part of parts) {
    let found = -1;
    for (let i = from; i < to; i++) {
      const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
      if (m && m[1].length > level && m[2].toLowerCase() === part) {
        found = i;
        level = m[1].length;
        break;
      }
    }
    if (found < 0) return text;
    from = found;
    let end = to;
    for (let i = found + 1; i < to; i++) {
      const m = /^(#{1,6})\s/.exec(lines[i]);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
    to = end;
  }
  return lines.slice(from, to).join('\n').trimEnd();
}

/** The URL when it is an absolute http or https URL, else null. Canvas files are untrusted input. */
export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
