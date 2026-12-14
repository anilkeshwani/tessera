// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import * as fuzzy from '@/core/search/fuzzy';
import { createNotesProvider, type NoteItem } from '@/features/core/palette/notesProvider';
import { NOTE_SCORE_LIMIT } from '@/features/core/palette/noteCandidates';

afterEach(() => vi.restoreAllMocks());
async function appWith(paths: string[], aliases: Record<string, string[]> = {}, recent: string[] = [], unresolved: string[] = []) {
  const vault = new Vault(new MemoryFS('Notes fixture', Object.fromEntries(paths.map((p) => [p, 'Invented note.']))));
  await vault.load();
  return {
    vault, settings: { store: { files: { excluded: ['Archive'] } } },
    metadata: { aliases: (p: string) => aliases[p] ?? [], unresolvedLinks: new Map([['Source.md', new Map(unresolved.map((name) => [name, 1]))]]) },
    workspace: { recentFiles: () => recent }, platform: { isApple: true },
    commands: new CommandRegistry({ os: 'mac' }),
  } as unknown as App;
}
const pathsOf = (items: NoteItem[]) => items.filter((i) => i.kind === 'file').map((i) => i.entry.path);
const kindsOf = (items: NoteItem[]) => items.map((i) => (i.kind === 'file' ? i.entry.path : `${i.kind}:${i.name}`));
const typed = (text: string) => Array.from(text, (_, i) => text.slice(0, i + 1));

describe('note candidates', () => {
  it('formats footer hints through the command registry on each platform', async () => {
    const app = await appWith(['Plan.md']);
    expect(createNotesProvider(app).hints.map((hint) => hint.key)).toEqual(['↩', '⌘↩', '⇧↩']);
    app.commands = new CommandRegistry({ os: 'windows' });
    expect(createNotesProvider(app).hints.map((hint) => hint.key)).toEqual(['Enter', 'Ctrl+Enter', 'Shift+Enter']);
  });
  it('finds folder paths when typing the first slash enables path matching', async () => {
    const app = await appWith(['Projects/Plan.md', 'Elsewhere.md']);
    const p = createNotesProvider(app);
    for (const q of ['P', 'Pr', 'Pro', 'Proj', 'Proje', 'Projec', 'Project', 'Projects', 'Projects/']) p.query(q);
    expect(pathsOf(p.query('Projects/').sections[0].items)).toEqual(['Projects/Plan.md']);
    expect(p.query('Projects/Plan')).toEqual(createNotesProvider(app).query('Projects/Plan'));
  });

  it('finds a note by folder and name typed one key at a time, spaces included', async () => {
    const people = ['Ada Lovelace', 'Adam Lovell', 'Grace Hopper', 'Alan Turing'].map((name) => `People/${name}.md`);
    const clippings = Array.from({ length: 3000 }, (_, i) => `Clippings/People and a half-dozen loaves ${i}.md`);
    const app = await appWith([...people, ...clippings], {}, [], ['Ada Lovelace', 'People/Ada Lovelace']);
    for (const query of ['people/ada lovela', 'People/Ada Lovela', 'people/ada lovelace.md']) {
      const p = createNotesProvider(app);
      p.query('');
      let items: NoteItem[] = [];
      for (const q of typed(query)) items = p.query(q).sections[0].items;
      expect(pathsOf(items)).toEqual(['People/Ada Lovelace.md']);
      expect(kindsOf(items)).toEqual(kindsOf(createNotesProvider(app).query(query).sections[0].items));
    }
  });

  it('lists every note on disk before a link to a note that does not exist', async () => {
    const paths = ['People/Ada Lovelace notes.md', 'Adabas lovely.md', 'img/Ada.png', 'Archive/Ada.md'];
    const app = await appWith(paths, {}, [], ['Ada', 'Ada Lovelace', 'People/Ada']);
    const query = (q: string) => kindsOf(createNotesProvider(app).query(q).sections[0].items);
    // "Ada" names an unresolved link exactly; a weaker match on a real file, an image and an excluded note still come first.
    expect(query('ada')).toEqual(['Adabas lovely.md', 'People/Ada Lovelace notes.md', 'img/Ada.png', 'Archive/Ada.md', 'unresolved:Ada', 'unresolved:Ada Lovelace', 'unresolved:People/Ada']);
    expect(query('adal')).toEqual(['Adabas lovely.md', 'People/Ada Lovelace notes.md', 'unresolved:Ada Lovelace', 'create:adal']);
    expect(query('people/ada')).toEqual(['People/Ada Lovelace notes.md', 'unresolved:People/Ada', 'create:people/ada']);
  });

  it('keeps notes on disk in the list when more unresolved links match than it scores', async () => {
    const unresolved = Array.from({ length: NOTE_SCORE_LIMIT + 50 }, (_, i) => `Plan ${i}`);
    const app = await appWith(['Deep/Folder/Unrelated plain note.md'], {}, [], unresolved);
    const items = createNotesProvider(app).query('plan').sections[0].items;
    expect(kindsOf(items)[0]).toBe('Deep/Folder/Unrelated plain note.md');
    expect(items).toHaveLength(121);
  });

  it('bounds full scores and retains survivors beyond the visible shortlist', async () => {
    const app = await appWith(Array.from({ length: 10_000 }, (_, i) => `Project ${String(i).padStart(5, '0')}.md`));
    const p = createNotesProvider(app);
    const score = vi.spyOn(fuzzy, 'fuzzyMatchPrepared');
    const broad = p.query('project');
    expect(broad.matches).toBe(10_000);
    expect(score.mock.calls.length).toBeLessThanOrEqual(NOTE_SCORE_LIMIT);
    expect(pathsOf(broad.sections[0].items)).toEqual(Array.from({ length: 120 }, (_, i) => `Project ${String(i).padStart(5, '0')}.md`));
    score.mockClear();
    expect(pathsOf(p.query('project 09999').sections[0].items)).toEqual(['Project 09999.md']);
    expect(score.mock.calls.length).toBeLessThanOrEqual(NOTE_SCORE_LIMIT);
  });

  it('keeps exact names, recent notes, aliases and exclusions in relevance order', async () => {
    const app = await appWith(['Plan.md', 'Plans.md', 'Recent plan.md', 'Other.md', 'Archive/Plan.md', 'diagram.png'], { 'Other.md': ['Plan'] }, ['Recent plan.md']);
    const result = createNotesProvider(app).query('plan');
    expect(pathsOf(result.sections[0].items)).toEqual(['Plan.md', 'Other.md', 'Recent plan.md', 'Plans.md', 'Archive/Plan.md']);
    expect(result.sections[0].items.find((i) => i.kind === 'file' && i.entry.path === 'Other.md')).toMatchObject({ alias: 'Plan', ranges: [[0, 4]] });
    expect(result.sections[0].items.some((i) => i.kind === 'create')).toBe(false);
  });

  it('narrows using folded queries and keeps accent highlights', async () => {
    const app = await appWith(['Résumé.md', 'field-notes.md']);
    const p = createNotesProvider(app);
    for (const q of ['r', 're', 'res', 'resume']) expect(pathsOf(p.query(q).sections[0].items)).toEqual(['Résumé.md']);
    expect(p.query('résumé').sections[0].items[0]).toMatchObject({ ranges: [[0, 6]] });
    p.query('field ');
    expect(pathsOf(p.query('field notes').sections[0].items)).toEqual(['field-notes.md']);
  });
});
