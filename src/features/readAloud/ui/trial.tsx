import { createSignal, For } from 'solid-js';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives';
import { infoOf } from '../engines/registry';

/**
 * Ratings for the engine trial. They stay on this device (localStorage), apart from the vault, until
 * the user exports them as a note.
 */

export interface Rating {
  engine: string;
  voice: string;
  voiceName: string;
  /** 1 to 5. */
  score: number;
  comment: string;
  /** Title of the note that was being read. */
  note: string;
  /** ISO date and time. */
  at: string;
}

export const RATINGS_KEY = 'tessera:read-aloud-ratings';

export function loadRatings(): Rating[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RATINGS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((r) => r && typeof r.engine === 'string' && typeof r.score === 'number') : [];
  } catch {
    return [];
  }
}

export function saveRating(r: Rating): void {
  const all = loadRatings();
  all.push(r);
  localStorage.setItem(RATINGS_KEY, JSON.stringify(all));
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** The ratings as a Markdown note: a summary per engine and voice, then every entry. */
export function ratingsMarkdown(ratings: Rating[], today: string): string {
  const groups = new Map<string, Rating[]>();
  for (const r of ratings) groups.set(`${r.engine}\u0000${r.voice}`, [...(groups.get(`${r.engine}\u0000${r.voice}`) ?? []), r]);
  const lines = [`# Read aloud engine trial`, '', `Exported ${today}. ${ratings.length} ratings.`, '', '## Summary', '', '| Engine | Voice | Ratings | Average |', '| --- | --- | --- | --- |'];
  const rows = [...groups.values()].map((list) => {
    const avg = list.reduce((n, r) => n + r.score, 0) / list.length;
    return { list, avg };
  });
  rows.sort((a, b) => b.avg - a.avg);
  for (const { list, avg } of rows) {
    const r = list[0];
    lines.push(`| ${esc(infoOf(r.engine)?.name ?? r.engine)} | ${esc(r.voiceName || r.voice)} | ${list.length} | ${avg.toFixed(1)} |`);
  }
  lines.push('', '## Entries', '');
  for (const r of ratings) {
    const head = `- ${r.at.slice(0, 16).replace('T', ' ')}, ${infoOf(r.engine)?.name ?? r.engine}, ${r.voiceName || r.voice}: ${'★'.repeat(r.score)}${'☆'.repeat(5 - r.score)}`;
    lines.push(r.note ? `${head} (reading "${esc(r.note)}")` : head);
    if (r.comment.trim()) lines.push(`  ${esc(r.comment)}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function exportRatingsNote(app: App): Promise<void> {
  const ratings = loadRatings();
  if (!ratings.length) {
    app.ui.notice('There are no ratings to export yet. Turn on "Engine trial" in the Read aloud settings to rate voices while listening.');
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const path = app.vault.availablePath('', `Read aloud trial ${today}`, 'md');
  await app.vault.create(path, ratingsMarkdown(ratings, today));
  await app.workspace.openFile(path);
}

export function openRatingDialog(app: App, ctx: { engine: string; voice: string; voiceName: string; note: string }): void {
  const [score, setScore] = createSignal(0);
  const [comment, setComment] = createSignal('');
  const engineName = infoOf(ctx.engine)?.name ?? ctx.engine;
  app.ui.modal({
    title: 'Rate this voice',
    class: 'ra-rating-dialog',
    content: (close) => (
      <form
        class="ra-rating"
        onSubmit={(e) => {
          e.preventDefault();
          if (!score()) return;
          saveRating({ ...ctx, score: score(), comment: comment(), at: new Date().toISOString() });
          app.ui.notice(`Saved your rating of ${ctx.voiceName}.`);
          close();
        }}
      >
        <p class="ra-rating-what">
          {engineName}, {ctx.voiceName}
        </p>
        <div class="ra-stars" role="radiogroup" aria-label="Rating">
          <For each={[1, 2, 3, 4, 5]}>
            {(n) => (
              <button type="button" role="radio" aria-checked={score() === n} aria-label={`${n} of 5`} classList={{ 'is-on': score() >= n }} onClick={() => setScore(n)}>
                {score() >= n ? '★' : '☆'}
              </button>
            )}
          </For>
        </div>
        <textarea class="ra-rating-note" rows={3} placeholder="What stood out: inflection, pacing, names, numbers" value={comment()} onInput={(e) => setComment(e.currentTarget.value)} />
        <div class="ra-rating-actions">
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!score()}>
            Save rating
          </Button>
        </div>
      </form>
    ),
  });
}
