import type { OpenIn } from '@/core/settings';
import type { Vault } from '@/core/vault';
import type { Leaf, OpenOptions, ViewState } from '../api';

export interface NavPrefs {
  openLinksIn?: OpenIn;
  openExplorerIn?: OpenIn;
  reuseOpenTab: boolean;
}

export interface NavLeaf {
  id: string;
  file?: string;
  type: string;
}

export type OpenPlan =
  /** Show the note in this existing tab. */
  | { kind: 'reuse'; leafId: string }
  /** Open as `opts` says, with the target and focus already decided. */
  | { kind: 'open'; target: NonNullable<OpenOptions['target']>; focus?: boolean };

/**
 * The single place that decides where a file opens. A caller that passes `target` "tab", "split-*"
 * or "window" made an explicit gesture (Cmd+click, middle click, "Open in new tab"), and that
 * always wins. Otherwise the click is plain: an existing tab that shows the note is focused when
 * reuse is on, and the setting for the click's origin picks current tab, new tab or background tab.
 */
export function planOpen(
  path: string, type: string, opts: OpenOptions | undefined, prefs: NavPrefs, active: NavLeaf | null, leaves: readonly NavLeaf[],
): OpenPlan {
  const target = opts?.target ?? 'current';
  if (target !== 'current') return { kind: 'open', target, focus: opts?.focus };
  // The tab already showing the note keeps it even with reuse off; only another tab needs the setting.
  const same = (l: NavLeaf) => l.file === path && l.type === type;
  const hit = active && same(active) ? active : prefs.reuseOpenTab ? leaves.find(same) : undefined;
  if (hit) return { kind: 'reuse', leafId: hit.id };
  const pref = opts?.origin === 'link' ? prefs.openLinksIn : opts?.origin === 'explorer' ? prefs.openExplorerIn : 'current';
  if (!pref || pref === 'current') return { kind: 'open', target: 'current', focus: opts?.focus };
  return { kind: 'open', target: 'tab', focus: opts?.focus ?? pref !== 'tab-background' };
}

/** What `WorkspaceImpl` offers to carry out a plan. */
export interface NavHost {
  app: { settings: { store: { files: NavPrefs } }; vault?: Pick<Vault, 'get'> };
  activeLeaf(): Leaf | null;
  leaves(): Leaf[];
  focusLeaf(leaf: Leaf, opts?: OpenOptions): void;
  targetLeaf(opts: OpenOptions | undefined, state: ViewState): Leaf;
  noteRecent(path: string): void;
}

/** Opens `path`: focuses the tab that shows it when the policy says so, otherwise opens it where the policy decides. */
export function openWithPolicy(ws: NavHost, path: string, type: string, opts?: OpenOptions): Leaf {
  const entry = ws.app.vault?.get(path);
  if (entry?.initialCursor !== undefined) {
    opts = { ...opts, state: { cursor: entry.initialCursor, ...opts?.state } };
    delete entry.initialCursor;
  }
  const info = (l: Leaf): NavLeaf => ({ id: l.id, file: l.viewState().file, type: l.viewState().type });
  const cur = ws.activeLeaf();
  const plan = planOpen(path, type, opts, ws.app.settings.store.files, cur && info(cur), ws.leaves().map(info));
  if (plan.kind === 'reuse') {
    const leaf = ws.leaves().find((l) => l.id === plan.leafId)!;
    // Applying the subpath or selection through the view state makes the view scroll to it.
    if (opts?.state) leaf.setViewState({ ...leaf.viewState(), state: { ...(leaf.viewState().state ?? {}), ...opts.state } }, { replace: true });
    ws.focusLeaf(leaf, opts);
    return leaf;
  }
  const where = { ...opts, target: plan.target, focus: plan.focus };
  const leaf = ws.targetLeaf(where, { type, file: path, state: opts?.state ? { ...opts.state } : undefined });
  ws.focusLeaf(leaf, where);
  ws.noteRecent(path);
  return leaf;
}
