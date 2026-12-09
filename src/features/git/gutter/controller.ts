import { Compartment, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createEffect, createRoot, on } from 'solid-js';
import type { App } from '@/core/app';
import type { EditorHandle } from '@/editor/api';
import type { GitStore } from '../api';
import { blameText, gitBlame, setBlameLines } from './blame';
import { carriesHunks, gitGutter, gutterHunks, setGutterBase } from './extension';
import { hunkPatch } from './hunkOps';
import { splitLines } from './lineDiff';
import type { NoteStats } from './noteStats';
import { gitSettings } from './settings';

const BLAME_DEBOUNCE_MS = 900;

interface Attached {
  view: EditorView;
  gutter: Compartment;
  blame: Compartment;
  path: string;
  baseText: string | null | undefined;
  blameTimer?: ReturnType<typeof setTimeout>;
  blameOn: boolean;
  gutterOn: boolean;
}

/**
 * Attaches change markers and the blame annotation to the markdown editor of the active tab. The
 * editor has no extension hook for features, so this reconfigures the live CodeMirror view through
 * `EditorHandle.cm`. Returns the dispose function; call it from the feature's teardown.
 */
export function installGutter(app: App, store: GitStore, stats?: NoteStats): () => void {
  const views = new Map<EditorView, Attached>();
  let disposed = false;

  const stage = (a: Attached) => (hunk: Parameters<typeof hunkPatch>[3], base: string[], doc: string) => {
    const repoPath = store.toRepoPath(a.path);
    const patch = hunkPatch(repoPath, base, splitLines(doc), hunk);
    void store.run('Staging change...', (g, id) => g.applyPatch(id, patch, { target: 'index' }));
  };

  const readBase = async (a: Attached) => {
    const git = store.native;
    if (!git || !store.repo()?.root) return null;
    try {
      return await git.showFile(store.vaultId, '', store.toRepoPath(a.path));
    } catch {
      return null;
    }
  };

  const refreshBase = async (a: Attached) => {
    const text = await readBase(a);
    if (disposed || !a.view.dom.isConnected || text === a.baseText) return;
    a.baseText = text;
    a.view.dispatch({ effects: setGutterBase(text) });
  };

  const readBlame = async (a: Attached, ed: EditorHandle | null) => {
    const git = store.native;
    if (!git || !a.blameOn || !a.view.dom.isConnected) return;
    // Blame reads the saved file, so unsaved text is written first and the result is dropped if typing continued.
    await ed?.save?.();
    const snapshot = a.view.state.doc;
    try {
      const lines = await git.blame(store.vaultId, store.toRepoPath(a.path));
      if (!disposed && a.blameOn && a.view.state.doc.eq(snapshot)) a.view.dispatch({ effects: setBlameLines(lines) });
    } catch {
      // Untracked and new files have no blame.
    }
  };

  const scheduleBlame = (a: Attached, ed: EditorHandle | null) => {
    clearTimeout(a.blameTimer);
    a.blameTimer = setTimeout(() => void readBlame(a, ed), BLAME_DEBOUNCE_MS);
  };

  const attach = (ed: EditorHandle): Attached => {
    const view = ed.cm;
    let a = views.get(view);
    if (a) return a;
    a = { view, gutter: new Compartment(), blame: new Compartment(), path: ed.path, baseText: undefined, blameOn: false, gutterOn: false };
    views.set(view, a);
    const self = a;
    // Typing clears the blame (its lines have moved); read it again once typing pauses.
    const onEdit = EditorView.updateListener.of((u) => u.docChanged && self.blameOn && scheduleBlame(self, ed));
    const onHunks = EditorView.updateListener.of((u) => {
      if (stats && self.gutterOn && u.transactions.some(carriesHunks)) stats.set(self.path, gutterHunks(u.state));
    });
    view.dispatch({ effects: StateEffect.appendConfig.of([a.gutter.of([]), a.blame.of([]), onEdit, onHunks]) });
    return a;
  };

  const sync = (ed: EditorHandle | null) => {
    // An encrypted note's buffer is never compared with its ciphertext in the index.
    if (ed && /\.age$/i.test(ed.path)) ed = null;
    for (const [v, a] of views) if (!v.dom.isConnected) {
      clearTimeout(a.blameTimer);
      stats?.set(a.path, null);
      views.delete(v);
    }
    if (!ed) return;
    const settings = gitSettings(app);
    const repo = !!store.repo()?.root;
    const a = attach(ed);
    a.path = ed.path;
    const wantGutter = settings.gutter && repo;
    const wantBlame = settings.blame && repo;
    if (wantGutter !== a.gutterOn) {
      a.gutterOn = wantGutter;
      a.baseText = undefined;
      if (!wantGutter) stats?.set(a.path, null);
      a.view.dispatch({ effects: a.gutter.reconfigure(wantGutter ? gitGutter({ stage: stage(a) }) : []) });
    }
    if (wantBlame !== a.blameOn) {
      a.blameOn = wantBlame;
      a.view.dispatch({ effects: a.blame.reconfigure(wantBlame ? gitBlame() : []) });
    }
    if (wantGutter) void refreshBase(a);
    if (wantBlame) scheduleBlame(a, ed);
  };

  const dispose = createRoot((disposeRoot) => {
    createEffect(
      on(
        () => [app.workspace.activeEditor(), gitSettings(app).gutter, gitSettings(app).blame, store.repo()?.root, store.status()] as const,
        ([ed]) => sync(ed),
      ),
    );
    const off = store.native?.onChange(() => {
      for (const a of views.values()) if (gitSettings(app).gutter) void refreshBase(a);
    });
    return () => {
      off?.();
      disposeRoot();
    };
  });

  return () => {
    disposed = true;
    dispose();
    for (const a of views.values()) clearTimeout(a.blameTimer);
    for (const [view, a] of views) {
      if (view.dom.isConnected) view.dispatch({ effects: [a.gutter.reconfigure([]), a.blame.reconfigure([])] });
    }
    views.clear();
  };
}

export { blameText };
