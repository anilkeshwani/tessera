import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { LARGE_PARAGRAPH_CHARS } from '@/editor/syntax/large_paragraph';
import { budgetMs } from '../timingBudget';

function names(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [markdownSupport()] });
  const out: string[] = [];
  ensureSyntaxTree(state, doc.length, 5000)!.iterate({ enter: (n) => { out.push(n.name); } });
  return out;
}

function line(i: number): string {
  return `line ${i} has *emphasis* and [[a link]] and #tag text to fill the paragraph`;
}

function hugeParagraph(chars: number): string {
  const lines: string[] = [];
  for (let n = 0, i = 0; n < chars; i++) {
    const l = line(i);
    lines.push(l);
    n += l.length + 1;
  }
  return lines.join('\n');
}

describe('large paragraph inline parsing', () => {
  it('parses a normal paragraph with inline syntax', () => {
    const n = names('a *b* [[c]] #d\n\nsecond');
    expect(n).toContain('Emphasis');
    expect(n).toContain('WikiLink');
    expect(n).toContain('Tag');
  });

  it('keeps inline syntax up to the threshold and drops it above', () => {
    expect(names(hugeParagraph(LARGE_PARAGRAPH_CHARS - 2000))).toContain('Emphasis');
    const big = names(hugeParagraph(LARGE_PARAGRAPH_CHARS + 2000));
    expect(big).toContain('Paragraph');
    expect(big).not.toContain('Emphasis');
    expect(big).not.toContain('WikiLink');
  });

  it('still parses the blocks around an oversized paragraph', () => {
    const n = names(`# Title\n\n${hugeParagraph(LARGE_PARAGRAPH_CHARS + 2000)}\n\n- *item*\n\n## Next\n`);
    expect(n).toContain('ATXHeading1');
    expect(n).toContain('ATXHeading2');
    expect(n).toContain('BulletList');
    expect(n).toContain('Emphasis');
  });

  it('lets a setext underline claim an oversized paragraph as a heading', () => {
    expect(names(`${hugeParagraph(LARGE_PARAGRAPH_CHARS + 2000)}\n---\n`)).toContain('SetextHeading2');
  });

  it('bounds the parse time of an edit in a 1 MB paragraph', () => {
    const doc = hugeParagraph(1_000_000);
    let state = EditorState.create({ doc, extensions: [markdownSupport()] });
    ensureSyntaxTree(state, state.doc.length, 10_000);
    const times: number[] = [];
    for (let i = 0; i < 8; i++) {
      const at = Math.floor(state.doc.length / 2);
      const t0 = performance.now();
      state = state.update({ changes: { from: at, insert: 'a' } }).state;
      ensureSyntaxTree(state, state.doc.length, 10_000);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[times.length >> 1]).toBeLessThan(budgetMs(60));
  });
});
