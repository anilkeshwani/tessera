// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRatings, ratingsMarkdown, RATINGS_KEY, saveRating, type Rating } from '@/features/readAloud/ui/trial';

const first: Rating = {
  engine: 'system',
  voice: 'reed',
  voiceName: 'Reed | English',
  score: 4,
  comment: 'Clear inflection.',
  at: '2026-12-08T14:23:00.000Z',
  chunking: 'sentence',
  rate: 1.25,
  content: 'article',
};

const noteTitle = 'Private note title';
const noteText = 'Private note text';

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('trial rating storage', () => {
  it('appends ratings with their setup and optional content kind', () => {
    expect(loadRatings()).toEqual([]);
    const second: Rating = { ...first, content: undefined, chunking: 'pair', rate: 1.5 };
    saveRating(first);
    saveRating(second);

    const stored = JSON.parse(localStorage.getItem(RATINGS_KEY)!);
    expect(stored).toEqual([first, second]);
    expect(stored[1]).not.toHaveProperty('content');
    expect(loadRatings()).toEqual(stored);
  });

  it('omits note fields even if the caller passes them', () => {
    const rating = { ...first, note: noteTitle, text: noteText };
    saveRating(rating);

    expect(localStorage.getItem(RATINGS_KEY)).toBe(JSON.stringify([first]));
    expect(loadRatings()).toEqual([first]);
  });

  it('removes old note fields from storage on the first load', () => {
    const legacy = {
      engine: first.engine, voice: first.voice, voiceName: first.voiceName, score: first.score,
      comment: first.comment, at: first.at, note: noteTitle,
    };
    localStorage.setItem(RATINGS_KEY, JSON.stringify([legacy, first]));
    vi.mocked(localStorage.setItem).mockClear();

    const loaded = loadRatings();
    expect(loaded[0]).toMatchObject({ engine: legacy.engine, score: legacy.score, comment: legacy.comment });
    expect(loaded[0]).not.toHaveProperty('note');
    expect(loaded[1]).toEqual(first);
    expect(localStorage.getItem(RATINGS_KEY)).not.toContain(noteTitle);
    expect(localStorage.getItem(RATINGS_KEY)).not.toContain('"note"');
    expect(loadRatings()).toEqual(loaded);
    expect(localStorage.setItem).toHaveBeenCalledTimes(1);

    const markdown = ratingsMarkdown(loaded, '2026-12-09');
    expect(markdown).not.toContain(noteTitle);
    expect(markdown).toContain('Unknown chunking, Unknown speed');
  });
});

describe('trial rating export', () => {
  it('summarizes engines by average and lists voices, kinds and entries', () => {
    const ratings: Rating[] = [
      { ...first, engine: 'Other | engine', voice: 'oak', voiceName: '', score: 2, content: undefined, chunking: 'paragraph', rate: 1, comment: '' },
      first,
      { ...first, score: 5, content: 'meeting', chunking: 'pair', rate: 1.5, comment: 'Easy to follow.\nEven at speed.' },
      { ...first, score: 3, voice: 'fern', voiceName: 'Fern', comment: '' },
    ];
    const markdown = ratingsMarkdown(ratings, '2026-12-09');
    const [summary, entries] = markdown.split('## Entries\n');
    expect(summary.split('\n')).toEqual([
      '# Read aloud engine trial',
      '',
      'Exported 2026-12-09. 4 ratings.',
      '',
      '## Summary by engine',
      '',
      '| Engine | Ratings | Average | Voices rated | Chunking used | Speeds |',
      '| --- | --- | --- | --- | --- | --- |',
      '| System voices | 3 | 4.0 | 2 | sentence, pair | 1.25x, 1.5x |',
      '| Other \\| engine | 1 | 2.0 | 1 | paragraph | 1x |',
      '',
      '### System voices',
      '',
      '| Voice | Ratings | Average |',
      '| --- | --- | --- |',
      '| Reed \\| English | 2 | 4.5 |',
      '| Fern | 1 | 3.0 |',
      '',
      '| Kind | Ratings | Average |',
      '| --- | --- | --- |',
      '| Meeting notes | 1 | 5.0 |',
      '| Article | 2 | 3.5 |',
      '',
      '### Other \\| engine',
      '',
      '| Voice | Ratings | Average |',
      '| --- | --- | --- |',
      '| oak | 1 | 2.0 |',
      '',
      '',
    ]);
    expect(entries.split('\n')).toEqual([
      '',
      '- 2026-12-08 14:23, Other \\| engine, oak: ★★☆☆☆, paragraph, 1x',
      '- 2026-12-08 14:23, System voices, Reed \\| English: ★★★★☆, sentence, 1.25x (Article)',
      '  Clear inflection.',
      '- 2026-12-08 14:23, System voices, Reed \\| English: ★★★★★, pair, 1.5x (Meeting notes)',
      '  Easy to follow. Even at speed.',
      '- 2026-12-08 14:23, System voices, Fern: ★★★☆☆, sentence, 1.25x (Article)',
      '',
    ]);
  });
});
