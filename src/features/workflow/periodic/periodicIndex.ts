/**
 * Which notes are periodic notes, and which notes were created or edited on each day. Built in one
 * pass over the vault's in-memory file list, then kept current from vault events, so opening the
 * calendar never reads a file or lists a folder again.
 */
import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { dailyNotePath, parseDailyPath } from '../daily/dailyLogic';
import { effectiveFormat, naming, parsePeriodPath, periodConfig, periodNotePath, weekSystem, type PeriodConfig, type PeriodNaming } from './config';
import { dateFromDay, dayFromDate, PERIOD_KINDS, type PeriodKind } from './periodDates';

export interface PeriodRef {
  kind: PeriodKind;
  start: number;
}

interface KindState {
  cfg: PeriodConfig;
  naming: PeriodNaming;
  /** Signature of everything that decides which paths match. */
  sig: string;
  match: (path: string) => number | null;
  /** Period start -> every note that names it. Usually one; a loose legacy format can give several. */
  notes: Map<number, string[]>;
}

/** Quiet time after a settings change before the vault is rematched, so typing a format scans once. */
export const REMATCH_DELAY = 250;

// An encrypted note (`2026-12-09.md.age`) is the period's note as much as its plain twin would be.
const isNote = (e: VaultEntry) => !e.isFolder && /\.(md|markdown)(\.age)?$/i.test(e.path);

function localDay(ms: number): number | null {
  return ms > 0 ? dayFromDate(new Date(ms)) : null;
}

export class PeriodicIndex {
  private kinds = new Map<PeriodKind, KindState>();
  private byPath = new Map<string, PeriodRef[]>();
  /** Local day -> notes created or last edited that day. */
  private touched = new Map<number, Set<string>>();
  private stamps = new Map<string, [created: number | null, edited: number | null]>();
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private rematchTimer: ReturnType<typeof setTimeout> | undefined;
  /** Full passes over the vault so far, for tests. */
  scans = 0;
  readonly version: Accessor<number>;
  private setVersion: (fn: (v: number) => number) => void;
  /** Milliseconds the last full build took, for the performance check. */
  buildMs = 0;

  constructor(private app: App) {
    [this.version, this.setVersion] = createSignal(0);
    this.rebuild();
    const v = app.vault;
    this.offs.push(
      v.on('create', (e) => this.add(e) && this.bump()),
      v.on('delete', (e) => this.remove(e.path) && this.bump()),
      v.on('rename', (e, old) => {
        const a = this.remove(old);
        const b = this.add(e);
        if (a || b) this.bump();
      }),
      v.on('modify', (e) => this.restamp(e) && this.bump()),
      v.on('loaded', () => {
        this.rebuild();
        this.bump();
      }),
      app.settings.onChange(() => this.scheduleRematch()),
    );
  }

  dispose(): void {
    clearTimeout(this.timer);
    clearTimeout(this.rematchTimer);
    this.offs.forEach((o) => o());
    this.offs = [];
  }

  /** Coalesces bursts (a folder move, a sync) into one update of the calendar. */
  private bump(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.setVersion((n) => n + 1);
    }, 30);
  }

  private stateFor(kind: PeriodKind): KindState {
    const cfg = periodConfig(this.app, kind);
    const ws = weekSystem(this.app);
    const n = naming(cfg, ws);
    const format = effectiveFormat(cfg);
    const legacy = kind === 'day' && (n.format.unsupported.length > 0 || n.format.unbalanced);
    const match = !cfg.enabled
      ? () => null
      : legacy
        ? (p: string) => {
            const d = parseDailyPath(p, { folder: cfg.folder, format, weekSystem: ws });
            return d ? dayFromDate(d.toDate()) : null;
          }
        : (p: string) => parsePeriodPath(n, p);
    return { cfg, naming: n, sig: JSON.stringify([cfg.enabled, cfg.folder, format, ws]), match, notes: new Map() };
  }

  private rebuild(): void {
    const t0 = performance.now();
    this.kinds.clear();
    this.byPath.clear();
    this.touched.clear();
    this.stamps.clear();
    for (const k of PERIOD_KINDS) this.kinds.set(k, this.stateFor(k));
    this.scans++;
    for (const e of this.app.vault.all()) if (isNote(e)) this.add(e);
    this.buildMs = performance.now() - t0;
  }

  /**
   * Settings fire on every keystroke in a format field. Matching rules that changed are applied
   * once the changes pause; `settle` applies them at once for a command that needs exact answers.
   */
  private scheduleRematch(): void {
    let pending = false;
    for (const k of PERIOD_KINDS) {
      const next = this.stateFor(k);
      const cur = this.kinds.get(k)!;
      if (next.sig === cur.sig) cur.cfg = next.cfg;
      else pending = true;
    }
    clearTimeout(this.rematchTimer);
    this.rematchTimer = pending ? setTimeout(() => this.settle(), REMATCH_DELAY) : undefined;
  }

  /** Applies a pending folder, format or week start change now. One pass over the vault covers every period that changed. */
  settle(): void {
    clearTimeout(this.rematchTimer);
    this.rematchTimer = undefined;
    const changed: KindState[] = [];
    for (const k of PERIOD_KINDS) {
      const next = this.stateFor(k);
      if (next.sig === this.kinds.get(k)!.sig) {
        this.kinds.get(k)!.cfg = next.cfg;
        continue;
      }
      for (const [p, refs] of this.byPath) {
        const rest = refs.filter((r) => r.kind !== k);
        if (rest.length) this.byPath.set(p, rest);
        else this.byPath.delete(p);
      }
      this.kinds.set(k, next);
      changed.push(next);
    }
    if (!changed.length) return;
    this.scans++;
    for (const e of this.app.vault.all()) if (isNote(e)) for (const st of changed) this.matchInto(st, e.path);
    this.bump();
  }

  private matchInto(st: KindState, path: string): boolean {
    const start = st.match(path.replace(/\.age$/i, ''));
    if (start === null) return false;
    const list = st.notes.get(start);
    if (!list) st.notes.set(start, [path]);
    else if (!list.includes(path)) list.push(path);
    const refs = this.byPath.get(path) ?? [];
    refs.push({ kind: st.cfg.kind, start });
    this.byPath.set(path, refs);
    return true;
  }

  private add(e: VaultEntry): boolean {
    if (!isNote(e)) return false;
    for (const st of this.kinds.values()) this.matchInto(st, e.path);
    this.stamp(e.path, e.stat.ctime, e.stat.mtime);
    return true;
  }

  private remove(path: string): boolean {
    const refs = this.byPath.get(path);
    if (refs) {
      for (const r of refs) {
        const st = this.kinds.get(r.kind)!;
        const rest = (st.notes.get(r.start) ?? []).filter((p) => p !== path);
        if (rest.length) st.notes.set(r.start, rest);
        else st.notes.delete(r.start);
      }
      this.byPath.delete(path);
    }
    const had = this.unstamp(path);
    return !!refs || had;
  }

  private stamp(path: string, ctime: number, mtime: number): void {
    const c = localDay(ctime);
    const m = localDay(mtime);
    this.stamps.set(path, [c, m]);
    for (const d of [c, m]) {
      if (d === null) continue;
      let set = this.touched.get(d);
      if (!set) this.touched.set(d, (set = new Set()));
      set.add(path);
    }
  }

  private unstamp(path: string): boolean {
    const s = this.stamps.get(path);
    if (!s) return false;
    this.stamps.delete(path);
    for (const d of s) {
      if (d === null) continue;
      const set = this.touched.get(d);
      set?.delete(path);
      if (set && !set.size) this.touched.delete(d);
    }
    return true;
  }

  /** Saves while typing land here: only a change of the edit day updates the calendar. */
  private restamp(e: VaultEntry): boolean {
    if (!isNote(e)) return false;
    const before = this.stamps.get(e.path);
    const m = localDay(e.stat.mtime);
    if (before && before[1] === m) return false;
    this.unstamp(e.path);
    this.stamp(e.path, e.stat.ctime, e.stat.mtime);
    return true;
  }

  // ---- queries (reactive through `version`) ----

  config(kind: PeriodKind): PeriodConfig {
    return this.kinds.get(kind)!.cfg;
  }

  namingOf(kind: PeriodKind): PeriodNaming {
    return this.kinds.get(kind)!.naming;
  }

  canonicalPath(kind: PeriodKind, start: number): string {
    const st = this.kinds.get(kind)!;
    if (kind === 'day') return dailyNotePath(dateFromDay(start), { folder: st.cfg.folder, format: effectiveFormat(st.cfg), weekSystem: weekSystem(this.app) });
    return periodNotePath(st.naming, start);
  }

  /** The existing note for a period, if any. With several, the one at the canonical path, else the first found. */
  noteFor(kind: PeriodKind, start: number): string | undefined {
    this.version();
    const list = this.kinds.get(kind)!.notes.get(start);
    if (!list) return undefined;
    if (list.length === 1) return list[0];
    const canonical = this.canonicalPath(kind, start);
    return list.find((p) => p === canonical) ?? list[0];
  }

  /** Period starts that have a note. */
  starts(kind: PeriodKind): IterableIterator<number> {
    this.version();
    return this.kinds.get(kind)!.notes.keys();
  }

  /** What periods a path is the note of. */
  refsOf(path: string | null | undefined): PeriodRef[] {
    this.version();
    return (path && this.byPath.get(path)) || [];
  }

  /** Notes created or last edited on a day, newest edit first. */
  touchedOn(day: number): string[] {
    this.version();
    const set = this.touched.get(day);
    if (!set) return [];
    const mtime = (p: string) => this.app.vault.get(p)?.stat.mtime ?? 0;
    return [...set].sort((a, b) => mtime(b) - mtime(a));
  }
}

const shared = new WeakMap<App, { index: PeriodicIndex; users: number }>();

/** The app's index, built on first use and dropped when its last user releases it. */
export function acquireIndex(app: App): { index: PeriodicIndex; release: () => void } {
  let s = shared.get(app);
  if (!s) shared.set(app, (s = { index: new PeriodicIndex(app), users: 0 }));
  s.users++;
  let released = false;
  return {
    index: s.index,
    release: () => {
      if (released) return;
      released = true;
      if (--s!.users === 0) {
        s!.index.dispose();
        shared.delete(app);
      }
    },
  };
}

/** The shared index when one exists, else a throwaway one for a single lookup. */
export function withIndex<T>(app: App, fn: (index: PeriodicIndex) => T): T {
  const { index, release } = acquireIndex(app);
  try {
    return fn(index);
  } finally {
    release();
  }
}
