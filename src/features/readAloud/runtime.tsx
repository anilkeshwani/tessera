import { createRoot, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { ReadAloudController } from './controller';
import { refreshNativeEngines, visibleEngines } from './engines/registry';
import { RATE_STEPS, readSettings, writeSettings } from './settings';
import { installHighlight } from './ui/highlight';
import { Transport } from './ui/Transport';
import { exportRatingsNote, openRatingDialog } from './ui/trial';
import './ui/readAloud.css';

export type ReadAloudRuntime = ReturnType<typeof createRuntime>;

/** The player, highlight and transport. Created on first use and kept until the feature is turned off. */
export function createRuntime(app: App, contextPoint: () => { x: number; y: number } | null) {
  return createRoot((disposeRoot) => {
    const ctl = new ReadAloudController(app);
    const hl = installHighlight(app, ctl);
    const [expanded, setExpanded] = createSignal(!readSettings(app).compact);
    const nativeEnginesReady = refreshNativeEngines();

    const host = document.createElement('div');
    host.className = 'ra-host';
    document.body.appendChild(host);
    const api = {
      ctl,
      detached: hl.detached,
      reattach: hl.reattach,
      expanded,
      setExpanded(v: boolean) {
        setExpanded(v);
        writeSettings(app, { compact: !v });
      },
      readNote(path: string) {
        return ctl.start({ kind: 'note', path });
      },
      readFromCursor() {
        const ed = app.workspace.activeEditor();
        if (!ed) return;
        return ctl.start({ kind: 'offset', path: ed.path, offset: ed.posToOffset(ed.getCursor('head')) });
      },
      readFromCursorOrTop() {
        const ed = app.workspace.activeEditor();
        if (ed) {
          const offset = ed.posToOffset(ed.getCursor('head'));
          return ctl.start(offset > 0 ? { kind: 'offset', path: ed.path, offset } : { kind: 'note', path: ed.path });
        }
        const f = app.workspace.activeFile();
        if (f && isMarkdown(f)) return ctl.start({ kind: 'note', path: f });
      },
      readSection() {
        const ed = app.workspace.activeEditor();
        if (!ed) return;
        return ctl.start({ kind: 'section', path: ed.path, offset: ed.posToOffset(ed.getCursor('head')) });
      },
      readSelection() {
        const ed = app.workspace.activeEditor();
        if (!ed) return;
        const from = ed.posToOffset(ed.getCursor('from'));
        const to = ed.posToOffset(ed.getCursor('to'));
        if (from === to) return;
        return ctl.start({ kind: 'selection', path: ed.path, from, to });
      },
      async readFromContextPoint() {
        const hit = await pointToOffset(app, contextPoint());
        if (!hit) return api.readFromCursorOrTop();
        const sel = window.getSelection();
        const ed = app.workspace.activeEditor();
        if (ed && ed.path === hit.path && ed.getSelection()) return api.readSelection();
        if (sel && !sel.isCollapsed && hit.selection) return ctl.start({ kind: 'selection', path: hit.path, from: hit.selection.from, to: hit.selection.to });
        return ctl.start({ kind: 'offset', path: hit.path, offset: hit.offset });
      },
      async readSectionAtContextPoint() {
        const hit = await pointToOffset(app, contextPoint());
        if (!hit) return api.readSection();
        return ctl.start({ kind: 'section', path: hit.path, offset: hit.offset });
      },
      faster(dir: 1 | -1) {
        const r = ctl.rate();
        const next = dir > 0 ? RATE_STEPS.find((s) => s > r + 0.001) : [...RATE_STEPS].reverse().find((s) => s < r - 0.001);
        if (next) ctl.setRate(next);
      },
      async revealNote() {
        const p = ctl.path();
        if (!p) return;
        const open = app.workspace.leavesForFile(p)[0];
        if (open) app.workspace.setActiveLeaf(open);
        else await app.workspace.openFile(p);
        hl.reattach();
      },
      async chooseVoice() {
        await nativeEnginesReady;
        ctl.preload();
        const items = visibleEngines().map((e) => ({ id: e.info.id, name: e.info.name }));
        app.ui.suggest({
          placeholder: 'Choose an engine',
          items: (q) => items.filter((i) => i.name.toLowerCase().includes(q.toLowerCase())),
          render: (i) => <span>{i.name}</span>,
          onChoose: (i) => void ctl.setEngine(i.id),
        });
      },
      rateVoice() {
        openRatingDialog(app, { engine: ctl.engineId(), voice: ctl.voiceId(), voiceName: ctl.voices().find((v) => v.id === ctl.voiceId())?.name ?? ctl.voiceId(), chunking: ctl.chunkLabel(), rate: ctl.rate() });
      },
      exportRatings() {
        return exportRatingsNote(app);
      },
      dispose() {
        disposeTransport();
        host.remove();
        void ctl.dispose();
        hl.dispose();
        disposeRoot();
      },
    };
    const disposeTransport = render(() => <Transport app={app} rt={api} />, host);
    return api;
  });
}

/** The note and source offset under a screen point, in an editor or in reading view. */
async function pointToOffset(app: App, at: { x: number; y: number } | null): Promise<{ path: string; offset: number; selection?: { from: number; to: number } } | null> {
  if (!at) return null;
  for (const leaf of app.workspace.leaves()) {
    const ed = leaf.editor;
    if (!ed || !ed.cm.dom.isConnected) continue;
    const box = ed.cm.dom.getBoundingClientRect();
    if (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom) continue;
    const pos = ed.cm.posAtCoords(at);
    if (pos != null) return { path: ed.path, offset: pos };
  }
  const el = document.elementFromPoint(at.x, at.y);
  const sec = el?.closest<HTMLElement>('.md-section');
  const view = el?.closest<HTMLElement>('.md-view');
  const leaf = view && app.workspace.leaves().find((l) => {
    const f = l.viewState().file;
    return !!f && l.viewState().type === 'markdown' && view.isConnected && l.active();
  });
  const path = leaf?.viewState().file ?? app.workspace.activeFile();
  if (!sec || !path || !isMarkdown(path)) return null;
  const text = await app.vault.read(path).catch(() => '');
  const line = Number(sec.dataset.lineStart);
  let offset = 0;
  for (let i = 0, l = 0; i < text.length && l < line; i++) if (text.charCodeAt(i) === 10) {
    l++;
    offset = i + 1;
  }
  return { path, offset };
}
