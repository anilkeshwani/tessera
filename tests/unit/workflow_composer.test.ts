import { describe, expect, it } from 'vitest';
import type { LinkRef } from '@/core/metadata/types';
import { appendBlock, applyExtractTemplate, redirectLinks, replaceLines, retargetLink, scanHeadings, sectionAtLine, sectionBody } from '@/features/workflow/composer/composerLogic';

describe('extract template', () => {
  it('fills the variables', () => {
    const out = applyExtractTemplate('{{content}}\n\n(from {{fromTitle}} as {{newTitle}} on {{date:YYYY}})', {
      content: 'text {{date}}', fromTitle: 'A', newTitle: 'B', date: new Date(2026, 0, 5), dateFormat: 'YYYY-MM-DD',
    });
    expect(out).toBe('text {{date}}\n\n(from A as B on 2026)');
  });
});

const doc = ['---', 'a: 1', '---', '# Top', 'intro', '## One', 'one', '```', '# not a heading', '```', '### Deep', 'deep', '## Two', 'two'].join('\n');

describe('sections', () => {
  it('scans headings outside code and frontmatter', () => {
    expect(scanHeadings(doc).map((h) => h.text)).toEqual(['Top', 'One', 'Deep', 'Two']);
  });
  it('finds the section under the cursor including nested headings', () => {
    const s = sectionAtLine(doc, 7)!;
    expect(s).toMatchObject({ heading: 'One', level: 2, startLine: 5, endLine: 11 });
    expect(sectionAtLine(doc, 11)!.heading).toBe('Deep');
    expect(sectionAtLine(doc, 13)).toMatchObject({ heading: 'Two', endLine: 13 });
    expect(sectionAtLine(doc, 1)).toBeNull();
  });
  it('cuts and trims a section', () => {
    const s = sectionAtLine(doc, 5)!;
    const { text, removed } = replaceLines(doc, s.startLine, s.endLine, '[[One]]');
    expect(text.split('\n').slice(3)).toEqual(['# Top', 'intro', '[[One]]', '## Two', 'two']);
    expect(sectionBody(removed)).toContain('one\n```');
    expect(sectionBody('## H\n\nbody\n\n')).toBe('body');
  });
  it('appends with one blank line', () => {
    expect(appendBlock('a\n', 'b')).toBe('a\n\nb\n');
    expect(appendBlock('', 'b')).toBe('b\n');
    expect(appendBlock('a', '  \n')).toBe('a');
  });
});

const ref = (original: string, start: number, markdown = false, extra: Partial<LinkRef> = {}): LinkRef => ({
  path: '', subpath: '', original, embed: original.startsWith('!'), markdown, pos: { start, end: start + original.length, line: 0 }, ...extra,
});

describe('link redirection', () => {
  it('retargets wikilinks keeping subpath and alias', () => {
    expect(retargetLink('[[Old#H|shown]]', false, 'New')).toBe('[[New#H|shown]]');
    expect(retargetLink('![[Old]]', false, 'Dir/New')).toBe('![[Dir/New]]');
    expect(retargetLink('[x](Old.md#h)', true, 'New Note.md')).toBe('[x](New%20Note.md#h)');
    expect(retargetLink('[x](<Old.md>)', true, 'New Note.md')).toBe('[x](<New Note.md>)');
  });
  it('rewrites every ref from the end', () => {
    const text = 'a [[Old]] b [[Old#H|x]] c [y](Old.md)';
    const refs = [ref('[[Old]]', 2), ref('[[Old#H|x]]', 12), ref('[y](Old.md)', 26, true)];
    const r = redirectLinks(text, refs, (rf) => (rf.markdown ? 'New.md' : 'New'));
    expect(r.text).toBe('a [[New]] b [[New#H|x]] c [y](New.md)');
    expect(r.count).toBe(3);
  });
  it('finds a link whose position went stale', () => {
    const r = redirectLinks('xx [[Old]]', [ref('[[Old]]', 0)], () => 'New');
    expect(r.text).toBe('xx [[New]]');
  });
  it('handles repeated identical links with stale positions without double edits', () => {
    const r = redirectLinks('[[Old]] [[Old]]', [ref('[[Old]]', 100), ref('[[Old]]', 200)], () => 'N');
    expect(r.text).toBe('[[N]] [[N]]');
    expect(r.count).toBe(2);
  });
  it('leaves refs already pointing at the target', () => {
    expect(redirectLinks('[[New]]', [ref('[[New]]', 0)], () => 'New')).toEqual({ text: '[[New]]', count: 0 });
  });
});
