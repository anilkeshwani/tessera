/** Last `size` key-to-paint samples in a fixed ring, so the probe never allocates while typing. */
export class LatencyRing {
  private readonly buf: Float32Array;
  private next = 0;
  private count = 0;

  constructor(readonly size = 60) {
    this.buf = new Float32Array(size);
  }

  push(ms: number): void {
    this.buf[this.next] = ms;
    this.next = (this.next + 1) % this.size;
    if (this.count < this.size) this.count++;
  }

  get length(): number {
    return this.count;
  }

  /** The newest `n` samples, oldest first. */
  last(n: number): number[] {
    const k = Math.min(n, this.count);
    const out = new Array<number>(k);
    for (let i = 0; i < k; i++) out[i] = this.buf[(this.next - k + i + this.size) % this.size];
    return out;
  }

  latest(): number | null {
    return this.count ? this.buf[(this.next - 1 + this.size) % this.size] : null;
  }
}

/** "0.8" under ten seconds, whole seconds under a minute, then minutes and hours, for "saved … ago". */
export function formatSaveAge(ms: number): { figure: string; unit: string } {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return { figure: s.toFixed(1), unit: 's' };
  if (s < 60) return { figure: String(Math.floor(s)), unit: 's' };
  if (s < 3600) return { figure: String(Math.floor(s / 60)), unit: 'min' };
  if (s < 86400) return { figure: String(Math.floor(s / 3600)), unit: 'h' };
  return { figure: String(Math.floor(s / 86400)), unit: 'd' };
}

/** How long until the save age display changes: fast while the tenths tick, slower after. */
export function saveAgeRefreshMs(ms: number): number {
  if (ms < 10_000) return 250;
  if (ms < 60_000) return 1000;
  return 30_000;
}

/** Bar heights for the sparkline as percentages of the tallest sample, at least one pixel's worth. */
export function sparkHeights(samples: readonly number[]): number[] {
  const max = Math.max(1, ...samples);
  return samples.map((v) => Math.max(10, Math.round((v / max) * 100)));
}

export interface CursorFigures {
  line: number;
  col: number;
  selected: number;
}

/** One-based line and column of the main cursor and the characters selected across all ranges. */
export function cursorFigures(state: {
  selection: { main: { head: number }; ranges: readonly { from: number; to: number }[] };
  doc: { lineAt(pos: number): { number: number; from: number } };
}): CursorFigures {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  let selected = 0;
  for (const r of state.selection.ranges) selected += r.to - r.from;
  return { line: line.number, col: head - line.from + 1, selected };
}

export interface VaultFigures {
  notes: number;
  links: number;
}

/** Counts directed pairs between distinct notes, matching the graph's resolved note links. */
export function vaultFigures(paths: readonly string[], resolvedLinks: ReadonlyMap<string, ReadonlyMap<string, number>>): VaultFigures {
  const notes = new Set(paths);
  let links = 0;
  for (const source of notes) {
    for (const target of resolvedLinks.get(source)?.keys() ?? []) {
      if (target !== source && notes.has(target)) links++;
    }
  }
  return { notes: notes.size, links };
}
