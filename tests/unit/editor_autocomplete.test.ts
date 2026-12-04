// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { App } from '@/core/app';
import { calloutSource, linkSource, slashSource, tagSource } from '@/editor/complete/sources';
import { liveContext } from '@/editor/live/context';

const files = [
  { path: 'Daily notes.md', stem: 'Daily notes', name: 'Daily notes.md', ext: 'md' },
  { path: 'Projects/Alpha.md', stem: 'Alpha', name: 'Alpha.md', ext: 'md' },
  { path: 'img/photo.png', stem: 'photo', name: 'photo.png', ext: 'png' },
];
const app = {
  vault: { files: () => files, markdownFiles: () => files.filter((f) => f.ext === 'md'), folders: () => [{ path: 'Projects', name: 'Projects' }], get: () => undefined },
  metadata: {
    aliases: (p: string) => (p === 'Projects/Alpha.md' ? ['First project'] : []),
    tagCounts: () => new Map([['#project', 3], ['#reading', 1]]),
    resolve: (p: string) => (p === 'Alpha' ? 'Projects/Alpha.md' : null),
    getCache: () => ({ headings: [{ heading: 'Budget', level: 2 }], blocks: { abc: {} }, sections: [] }),
  },
  commands: { available: () => [{ id: 'editor:insert-table', name: 'Insert table' }, { id: 'x:y', name: 'Toggle bold' }], hotkeysFor: () => [], keyLabel: () => undefined },
} as unknown as App;

function complete(source: (c: CompletionContext) => CompletionResult | null | Promise<CompletionResult | null>, doc: string) {
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(doc.length), extensions: [liveContext.of({ app, path: () => 'Note.md', resolve: () => null, properties: () => 'visible', showInlineTitle: () => false })] });
  return source(new CompletionContext(state, doc.length, false)) as CompletionResult | null;
}

describe('autocomplete sources', () => {
  it('suggests notes, aliases and other files after [[', () => {
    const r = complete(linkSource(app), 'see [[dn')!;
    expect(r.options[0].label).toBe('Daily notes');
    expect(complete(linkSource(app), 'see [[first')!.options[0].detail).toContain('alias of');
    expect(complete(linkSource(app), 'see [[pho')!.options[0].label).toBe('photo.png');
  });
  it('suggests headings and blocks after #', () => {
    expect(complete(linkSource(app), '[[Alpha#bud')!.options.map((o) => o.label)).toEqual(['Budget']);
    expect(complete(linkSource(app), '[[Alpha#^a')!.options.map((o) => o.label)).toEqual(['^abc']);
  });
  it('offers folders after notes with a folder type', () => {
    const options = complete(linkSource(app), '[[')!.options;
    expect(options.at(-1)).toMatchObject({ label: 'Projects/', type: 'folder' });
    expect(options[0].type).toBe('note');
  });
  it('suggests tags, slash commands and callout types', () => {
    expect(complete(tagSource(app), 'text #pro')!.options[0].label).toBe('project');
    expect(complete(tagSource(app), '# heading')).toBeNull();
    expect(complete(slashSource(app), '/table')!.options[0].displayLabel).toBe('Insert table');
    expect(complete(slashSource(app), 'a/b')).toBeNull();
    expect(complete(calloutSource(), '> [!wa')!.options.some((o) => o.label === 'warning')).toBe(true);
  });
});
