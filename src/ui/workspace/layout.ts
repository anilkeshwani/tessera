/**
 * Pure model of the main area: a recursive split tree whose leaves are tab groups.
 * Every function returns a new tree and never mutates its input, so the workspace can
 * reconcile the result into a Solid store keyed by `id`.
 */
import type { ViewState } from '@/ui/api';

export type SplitDir = 'row' | 'column';

export interface GroupNode {
  kind: 'group';
  id: string;
  /** Leaf ids in tab order. */
  tabs: string[];
  active: string | null;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  /** "row" places children side by side, "column" stacks them. */
  dir: SplitDir;
  children: LayoutNode[];
  /** Relative sizes, one per child, summing to 1. */
  sizes: number[];
}

export type LayoutNode = GroupNode | SplitNode;

export type Edge = 'left' | 'right' | 'top' | 'bottom';

let counter = 0;
export function newId(prefix: string): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function group(tabs: string[] = [], active: string | null = tabs[0] ?? null, id = newId('g')): GroupNode {
  return { kind: 'group', id, tabs, active };
}

export function groups(node: LayoutNode): GroupNode[] {
  if (node.kind === 'group') return [node];
  return node.children.flatMap(groups);
}

export function findGroup(node: LayoutNode, id: string): GroupNode | null {
  return groups(node).find((g) => g.id === id) ?? null;
}

export function groupOfTab(node: LayoutNode, tabId: string): GroupNode | null {
  return groups(node).find((g) => g.tabs.includes(tabId)) ?? null;
}

function mapGroups(node: LayoutNode, fn: (g: GroupNode) => LayoutNode | null): LayoutNode | null {
  if (node.kind === 'group') return fn(node);
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const next = mapGroups(c, fn);
    if (next) {
      children.push(next);
      sizes.push(node.sizes[i] ?? 1 / node.children.length);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return normalizeSplit({ ...node, children, sizes });
}

function normalizeSplit(node: SplitNode): SplitNode {
  // Flatten a child split that runs in the same direction into its parent.
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const s = node.sizes[i];
    if (c.kind === 'split' && c.dir === node.dir) {
      c.children.forEach((cc, j) => {
        children.push(cc);
        sizes.push(s * c.sizes[j]);
      });
    } else {
      children.push(c);
      sizes.push(s);
    }
  });
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return { ...node, children, sizes: sizes.map((s) => s / total) };
}

function updateGroup(root: LayoutNode, id: string, fn: (g: GroupNode) => GroupNode): LayoutNode {
  return mapGroups(root, (g) => (g.id === id ? fn(g) : g)) ?? group();
}

/** Inserts a tab into a group at `index` (end when omitted) and activates it. */
export function addTab(root: LayoutNode, groupId: string, tabId: string, index?: number, activate = true): LayoutNode {
  return updateGroup(root, groupId, (g) => {
    const tabs = g.tabs.filter((t) => t !== tabId);
    tabs.splice(index === undefined ? tabs.length : Math.max(0, Math.min(index, tabs.length)), 0, tabId);
    return { ...g, tabs, active: activate ? tabId : g.active ?? tabId };
  });
}

/**
 * Removes a tab. The neighbor to the right (or left) becomes active. A group left empty is
 * removed unless it is the only one.
 */
export function removeTab(root: LayoutNode, tabId: string, nextActive?: string | null): LayoutNode {
  const total = groups(root).length;
  const out = mapGroups(root, (g) => {
    const i = g.tabs.indexOf(tabId);
    if (i < 0) return g;
    const tabs = g.tabs.filter((t) => t !== tabId);
    if (tabs.length === 0 && total > 1) return null;
    let active = g.active;
    if (active === tabId) active = nextActive && tabs.includes(nextActive) ? nextActive : tabs[Math.min(i, tabs.length - 1)] ?? null;
    return { ...g, tabs, active };
  });
  return out ?? group();
}

export function setActiveTab(root: LayoutNode, tabId: string): LayoutNode {
  const g = groupOfTab(root, tabId);
  if (!g || g.active === tabId) return root;
  return updateGroup(root, g.id, (x) => ({ ...x, active: tabId }));
}

export function moveTab(root: LayoutNode, tabId: string, toGroup: string, index?: number): LayoutNode {
  const from = groupOfTab(root, tabId);
  if (!from) return root;
  if (from.id === toGroup) {
    return updateGroup(root, toGroup, (g) => {
      const tabs = g.tabs.filter((t) => t !== tabId);
      const old = g.tabs.indexOf(tabId);
      let at = index === undefined ? tabs.length : index;
      if (old < at) at -= 1;
      tabs.splice(Math.max(0, Math.min(at, tabs.length)), 0, tabId);
      return { ...g, tabs, active: tabId };
    });
  }
  // Add first so the target group survives even if it is the source's only sibling.
  const added = addTab(root, toGroup, tabId, index);
  const total = groups(added).length;
  return mapGroups(added, (g) => {
    if (g.id !== from.id) return g;
    const tabs = g.tabs.filter((t) => t !== tabId);
    if (tabs.length === 0 && total > 1) return null;
    const i = g.tabs.indexOf(tabId);
    return { ...g, tabs, active: g.active === tabId ? tabs[Math.min(i, tabs.length - 1)] ?? null : g.active };
  }) ?? added;
}

/**
 * Splits the group `targetGroup` at `edge` and places `tabId` in the new group. When `tabId`
 * already lives in another group, it moves. Returns the new tree and the new group's id.
 */
export function splitWithTab(root: LayoutNode, targetGroup: string, edge: Edge, tabId: string): { root: LayoutNode; groupId: string } {
  const fresh = group([tabId], tabId);
  const from = groupOfTab(root, tabId);
  let tree = root;
  if (from) {
    tree = mapGroups(tree, (g) => {
      if (g.id !== from.id) return g;
      const tabs = g.tabs.filter((t) => t !== tabId);
      // Splitting a group with itself as the only tab is a no-op.
      if (tabs.length === 0 && g.id === targetGroup) return g;
      if (tabs.length === 0) return null;
      return { ...g, tabs, active: g.active === tabId ? tabs[0] : g.active };
    }) ?? group();
    if (from.id === targetGroup && from.tabs.length === 1) return { root, groupId: from.id };
  }
  const dir: SplitDir = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const replace = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'group') {
      if (node.id !== targetGroup) return node;
      return { kind: 'split', id: newId('s'), dir, children: before ? [fresh, node] : [node, fresh], sizes: [0.5, 0.5] };
    }
    // Insert as a sibling when the parent already splits in this direction.
    const idx = node.children.findIndex((c) => c.kind === 'group' && c.id === targetGroup);
    if (idx >= 0 && node.dir === dir) {
      const children = [...node.children];
      const sizes = [...node.sizes];
      const half = sizes[idx] / 2;
      sizes[idx] = half;
      children.splice(before ? idx : idx + 1, 0, fresh);
      sizes.splice(before ? idx : idx + 1, 0, half);
      return { ...node, children, sizes };
    }
    return normalizeSplit({ ...node, children: node.children.map(replace) });
  };
  return { root: replace(tree), groupId: fresh.id };
}

export function setSizes(root: LayoutNode, splitId: string, sizes: number[]): LayoutNode {
  const walk = (n: LayoutNode): LayoutNode => {
    if (n.kind === 'group') return n;
    if (n.id === splitId) return { ...n, sizes };
    return { ...n, children: n.children.map(walk) };
  };
  return walk(root);
}

/** All tab ids in visual order. */
export function allTabs(root: LayoutNode): string[] {
  return groups(root).flatMap((g) => g.tabs);
}

/** Drops tab ids not in `known`, removing groups that end up empty. */
export function pruneTabs(root: LayoutNode, known: Set<string>): LayoutNode {
  const out = mapGroups(root, (g) => {
    const tabs = g.tabs.filter((t) => known.has(t));
    if (tabs.length === 0) return null;
    return { ...g, tabs, active: g.active && tabs.includes(g.active) ? g.active : tabs[0] };
  });
  return out ?? group();
}

/** Validates untrusted JSON into a layout tree, or null when it is malformed. */
export function parseLayout(raw: unknown): LayoutNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const n = raw as Record<string, unknown>;
  if (n.kind === 'group' && Array.isArray(n.tabs)) {
    const tabs = n.tabs.filter((t): t is string => typeof t === 'string');
    const active = typeof n.active === 'string' && tabs.includes(n.active) ? n.active : tabs[0] ?? null;
    return group(tabs, active, typeof n.id === 'string' ? n.id : newId('g'));
  }
  if (n.kind === 'split' && Array.isArray(n.children) && (n.dir === 'row' || n.dir === 'column')) {
    const children = n.children.map(parseLayout).filter((c): c is LayoutNode => !!c);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    let sizes = Array.isArray(n.sizes) && n.sizes.length === n.children.length ? (n.sizes as unknown[]).map(Number) : [];
    if (sizes.length !== children.length || sizes.some((s) => !(s > 0))) sizes = children.map(() => 1 / children.length);
    return normalizeSplit({ kind: 'split', id: typeof n.id === 'string' ? n.id : newId('s'), dir: n.dir, children, sizes });
  }
  return null;
}

/** Per-tab back and forward stacks. */
export interface TabHistory {
  back: ViewState[];
  forward: ViewState[];
}

const HISTORY_LIMIT = 50;

export function pushHistory(h: TabHistory, prev: ViewState): TabHistory {
  return { back: [...h.back, prev].slice(-HISTORY_LIMIT), forward: [] };
}

export function goBackHistory(h: TabHistory, current: ViewState): { history: TabHistory; state: ViewState } | null {
  if (h.back.length === 0) return null;
  const state = h.back[h.back.length - 1];
  return { history: { back: h.back.slice(0, -1), forward: [current, ...h.forward].slice(0, HISTORY_LIMIT) }, state };
}

export function goForwardHistory(h: TabHistory, current: ViewState): { history: TabHistory; state: ViewState } | null {
  if (h.forward.length === 0) return null;
  const state = h.forward[0];
  return { history: { back: [...h.back, current].slice(-HISTORY_LIMIT), forward: h.forward.slice(1) }, state };
}

/** `taken` is the width of the ribbon and the other sidebar. The sidebar's own minimum wins in a tiny window. */
export function clampSidebarWidth(width: number, windowWidth: number, taken: number): number {
  const max = Math.min(640, windowWidth - taken - 360);
  return Math.round(Math.max(180, Math.min(max, width)));
}
