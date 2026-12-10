import { createSignal, For } from 'solid-js';
import type { App } from '@/core/app';
import { Button, Select } from '@/ui/primitives';
import { infoOf } from '../engines/registry';

export type ContentKind = 'article' | 'briefing' | 'meeting' | 'profile' | 'other';

const CONTENT_LABELS: Record<ContentKind, string> = {
  article: 'Article',
  briefing: 'Briefing',
  meeting: 'Meeting notes',
  profile: 'Profile',
  other: 'Other',
};
const CONTENT_OPTIONS = (Object.keys(CONTENT_LABELS) as ContentKind[]).map((value) => ({ value, label: CONTENT_LABELS[value] }));

export interface Rating {
  engine: string;
  voice: string;
  voiceName: string;
  /** 1 to 5. */
  score: number;
  comment: string;
  /** ISO date and time. */
  at: string;
  chunking: string;
  rate: number;
  content?: ContentKind;
}

type RatingContext = Pick<Rating, 'engine' | 'voice' | 'voiceName' | 'chunking' | 'rate'>;

export const RATINGS_KEY = 'tessera:read-aloud-ratings';

type StoredRating = Omit<Rating, 'chunking' | 'rate'> & Partial<Pick<Rating, 'chunking' | 'rate'>>;

function ratingFields(r: StoredRating): Rating {
  const { engine, voice, voiceName, score, comment, at, chunking, rate, content } = r;
  // Older ratings did not capture the setup. Zero is outside the playback speed range.
  return {
    engine, voice, voiceName, score, comment, at, chunking: chunking ?? '', rate: rate ?? 0,
    ...(content && Object.hasOwn(CONTENT_LABELS, content) ? { content } : {}),
  };
}

export function loadRatings(): Rating[] {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(RATINGS_KEY) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const ratings = raw.filter((r) => r && typeof r.engine === 'string' && typeof r.score === 'number').map(ratingFields);
  if (raw.some((r) => r && Object.hasOwn(r, 'note'))) {
    try {
      localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings));
    } catch {
      // Keep the scrubbed ratings available if storage rejects the rewrite.
    }
  }
  return ratings;
}

export function saveRating(r: Rating): void {
  const all = loadRatings();
  all.push(ratingFields(r));
  localStorage.setItem(RATINGS_KEY, JSON.stringify(all));
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const engineName = (id: string) => infoOf(id)?.name ?? id;
const voiceName = (r: Rating) => r.voiceName || r.voice;
const speed = (rate: number) => rate > 0 ? `${rate}x` : 'Unknown speed';

function groupRatings<T extends Rating, K extends string>(ratings: T[], keyOf: (r: T) => K) {
  const groups = new Map<K, T[]>();
  for (const rating of ratings) {
    const key = keyOf(rating);
    const group = groups.get(key);
    if (group) group.push(rating);
    else groups.set(key, [rating]);
  }
  return [...groups].map(([key, list]) => ({
    key,
    list,
    average: list.reduce((sum, r) => sum + r.score, 0) / list.length,
  })).sort((a, b) => b.average - a.average);
}

export function ratingsMarkdown(ratings: Rating[], today: string): string {
  const engines = groupRatings(ratings, (r) => r.engine);
  const lines = [
    '# Read aloud engine trial', '', `Exported ${today}. ${ratings.length} ratings.`, '', '## Summary by engine', '',
    '| Engine | Ratings | Average | Voices rated | Chunking used | Speeds |', '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const { key, list, average } of engines) {
    const voices = new Set(list.map((r) => r.voice)).size;
    const chunking = [...new Set(list.map((r) => r.chunking || 'Unknown'))].join(', ');
    const speeds = [...new Set(list.map((r) => r.rate))].sort((a, b) => a - b).map(speed).join(', ');
    lines.push(`| ${esc(engineName(key))} | ${list.length} | ${average.toFixed(1)} | ${voices} | ${esc(chunking)} | ${speeds} |`);
  }
  for (const { key, list } of engines) {
    lines.push('', `### ${esc(engineName(key))}`, '', '| Voice | Ratings | Average |', '| --- | --- | --- |');
    for (const voice of groupRatings(list, (r) => r.voice)) {
      lines.push(`| ${esc(voiceName(voice.list[0]))} | ${voice.list.length} | ${voice.average.toFixed(1)} |`);
    }
    const tagged = list.filter((r): r is Rating & { content: ContentKind } => r.content !== undefined);
    const kinds = groupRatings(tagged, (r) => r.content);
    if (kinds.length) {
      lines.push('', '| Kind | Ratings | Average |', '| --- | --- | --- |');
      for (const kind of kinds) {
        lines.push(`| ${CONTENT_LABELS[kind.key]} | ${kind.list.length} | ${kind.average.toFixed(1)} |`);
      }
    }
  }
  lines.push('', '## Entries', '');
  for (const r of ratings) {
    const stars = '★'.repeat(r.score) + '☆'.repeat(5 - r.score);
    const kind = r.content ? ` (${CONTENT_LABELS[r.content]})` : '';
    lines.push(`- ${r.at.slice(0, 16).replace('T', ' ')}, ${esc(engineName(r.engine))}, ${esc(voiceName(r))}: ${stars}, ${esc(r.chunking || 'Unknown chunking')}, ${speed(r.rate)}${kind}`);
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

export function openRatingDialog(app: App, ctx: RatingContext): void {
  const [score, setScore] = createSignal(0);
  const [comment, setComment] = createSignal('');
  const [content, setContent] = createSignal<ContentKind | ''>('');
  app.ui.modal({
    title: 'Rate this voice',
    class: 'ra-rating-dialog',
    content: (close) => (
      <form
        class="dialog-body ra-rating"
        onSubmit={(e) => {
          e.preventDefault();
          if (!score()) return;
          saveRating({ ...ctx, score: score(), comment: comment(), at: new Date().toISOString(), content: content() || undefined });
          app.ui.notice(`Saved your rating of ${ctx.voiceName}.`);
          close();
        }}
      >
        <p class="ra-rating-what">
          {engineName(ctx.engine)}, {ctx.voiceName}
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
        <label class="ra-rating-content">
          Kind of content{' '}
          <Select value={content()} onChange={setContent} options={[{ value: '', label: 'None' }, ...CONTENT_OPTIONS]} />
        </label>
        <textarea class="ra-rating-note" rows={3} placeholder="What stood out: inflection, pacing, names, numbers" value={comment()} onInput={(e) => setComment(e.currentTarget.value)} />
        <div class="dialog-actions ra-rating-actions">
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
