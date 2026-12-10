import type { App } from '@/core/app';
import { basename, normalizePath, stem } from '@/core/path';
import { openDocs } from '@/editor/doc/openDocs';
import type { OpenOptions } from '@/ui/api';
import { dailyNotePath } from '../daily/dailyLogic';
import { createNoteAt, reportError } from '../shared/vaultUtils';
import { effectiveFormat, naming, PERIOD_LABEL, periodConfig, periodNotePath, weekSystem } from './config';
import { addPeriods, dateFromDay, dayFromDate, periodStart, type PeriodKind } from './periodDates';
import { withIndex } from './periodicIndex';
import { expandPeriodTemplate } from './periodTemplate';

/** Where the note for a period lives (or would be created). */
export function notePathFor(app: App, kind: PeriodKind, start: number): string {
  const cfg = periodConfig(app, kind);
  const ws = weekSystem(app);
  // Daily paths go through `dailyNotePath`, which keeps dayjs for formats the periodic engine cannot read.
  if (kind === 'day') return dailyNotePath(dateFromDay(start), { folder: cfg.folder, format: effectiveFormat(cfg), weekSystem: ws });
  return periodNotePath(naming(cfg, ws), start);
}

export function currentStart(app: App, kind: PeriodKind, now = new Date()): number {
  return periodStart(kind, dayFromDate(now), weekSystem(app));
}

async function readTemplate(app: App, kind: PeriodKind, template: string): Promise<string> {
  const t = normalizePath(template.trim());
  if (!t) return '';
  const path = app.vault.exists(t) ? t : app.vault.exists(`${t}.md`) ? `${t}.md` : null;
  if (!path) {
    app.ui.notice(`${PERIOD_LABEL[kind].adjective} note template "${t}" was not found. The note is empty.`, { kind: 'error' });
    return '';
  }
  return app.vault.read(path);
}

/** The text a new period note starts with: its template with the period's variables filled in. */
export async function periodNoteContent(app: App, kind: PeriodKind, start: number, path: string): Promise<string> {
  const cfg = periodConfig(app, kind);
  const tpl = await readTemplate(app, kind, cfg.template);
  if (!tpl) return '';
  const ws = weekSystem(app);
  const t = app.settings.store.templates;
  // Vault-relative paths without ".md": a bare name such as "30" from a nested format would resolve to another note.
  const neighbor = (n: number) => notePathFor(app, kind, addPeriods(kind, start, n, ws)).replace(/\.md$/i, '');
  return expandPeriodTemplate(tpl, {
    kind, start, ws, title: stem(path), previous: neighbor(-1), next: neighbor(1), now: new Date(), dateFormat: t.dateFormat, timeFormat: t.timeFormat,
  });
}

export interface OpenResult {
  path: string;
  /** The text written when the note was created by this call; null when it already existed. */
  created: string | null;
}

/** The period's existing note, which can sit at an older path, or else the path a new one gets. */
export function periodNotePathNow(app: App, kind: PeriodKind, start: number): string {
  return withIndex(app, (idx) => (idx.settle(), idx.noteFor(kind, start))) ?? notePathFor(app, kind, start);
}

/**
 * Opens a period's note, creating it from its template when it does not exist. Every way in (pane,
 * commands, ribbon, startup, URI) goes through here, so a period that is off never opens or creates.
 */
export async function openPeriodNote(app: App, kind: PeriodKind, start: number, opts: OpenOptions = {}): Promise<OpenResult | null> {
  const label = PERIOD_LABEL[kind].adjective.toLowerCase();
  if (!ensureEnabled(app, kind)) return null;
  try {
    let path = periodNotePathNow(app, kind, start);
    let created: string | null = null;
    if (!app.vault.exists(path)) {
      created = await periodNoteContent(app, kind, start, path);
      // Inside a locked folder the vault writes the note encrypted, at another path.
      path = (await createNoteAt(app, path, created)).path;
    }
    await app.workspace.openFile(path, opts);
    return { path, created };
  } catch (err) {
    reportError(app, `Could not open the ${label} note`, err);
    return null;
  }
}

/** False, with a notice that says how to turn it on, when the period is switched off. */
export function ensureEnabled(app: App, kind: PeriodKind): boolean {
  if (periodConfig(app, kind).enabled) return true;
  app.ui.notice(`${PERIOD_LABEL[kind].adjective} notes are off. Turn them on in Settings, Periodic notes.`);
  return false;
}

/** The existing note nearest to the active note's period (or the current one) in a direction. */
export function adjacentNote(app: App, kind: PeriodKind, dir: -1 | 1): string | null {
  return withIndex(app, (idx) => {
    idx.settle();
    const active = idx.refsOf(app.workspace.activeFile()).find((r) => r.kind === kind);
    const from = active?.start ?? currentStart(app, kind);
    let best: number | null = null;
    for (const s of idx.starts(kind)) {
      if (dir < 0 ? s < from && (best === null || s > best) : s > from && (best === null || s < best)) best = s;
    }
    return best === null ? null : idx.noteFor(kind, best) ?? null;
  });
}

const normalize = (t: string) => t.replace(/\r\n?/g, '\n');

/**
 * Deletes a note this app just created, as long as nobody has changed it since. An open editor
 * counts: its buffer and unsaved edits are checked, its saves are held while the file is compared
 * and deleted, and a save already on its way is waited for first.
 */
export async function undoCreate(app: App, path: string, content: string): Promise<boolean> {
  const kept = () => {
    app.ui.notice(`${basename(path)} has changed since it was created, so it was kept.`);
    return false;
  };
  if (!app.vault.exists(path)) return false;
  const docs = openDocs(app);
  const model = docs?.get(path);
  const doc = model && !model.disposed ? model : null;
  if (doc) {
    await doc.loaded;
    // Waits for a save in flight; a save that has not started yet shows as unsaved edits below.
    await doc.flush();
    if (doc.dirty || normalize(doc.text()) !== normalize(content)) return kept();
    doc.holdSaves(true);
    docs!.acquire(path);
  }
  try {
    if (!app.vault.exists(path)) return false;
    const now = await app.vault.read(path);
    // Checked again right before the delete: an edit typed while the file was read stays unsaved under the hold.
    if (normalize(now) !== normalize(content) || (doc && (doc.dirty || normalize(doc.text()) !== normalize(content)))) return kept();
    const removed = await app.vault.trashIfUnchanged(path, now, () => !doc || (!doc.disposed && !doc.dirty && normalize(doc.text()) === normalize(content)));
    return removed || kept();
  } finally {
    if (doc && !doc.disposed) {
      await doc.onModify();
      doc.holdSaves(false);
      await doc.flush();
    }
    if (doc) docs!.release(doc);
  }
}
