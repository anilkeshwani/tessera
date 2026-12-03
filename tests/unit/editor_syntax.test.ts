import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';

function tree(doc: string): string {
  const state = EditorState.create({ doc, extensions: [markdownSupport()] });
  const t = ensureSyntaxTree(state, doc.length, 5000)!;
  const out: string[] = [];
  t.iterate({ enter: (n) => { if (n.name !== 'Document') out.push(`${n.name}[${doc.slice(n.from, n.to).replace(/\n/g, '⏎')}]`); } });
  return out.join(' ');
}

describe('obsidian lezer extensions', () => {
  it('parses everything', () => {
    console.log(tree('---\ntitle: x\ntags: [a]\n---\n# H #tag\n\nSee [[Note#H|al]] and ![[img.png|100]] ==hi== %%c%% $x^2$ [^1] text ^abc\n\n$$\na+b\n$$\n\n%%\nblock\n%%\n\n[^1]: Def **b**\n  more\n\n> [!note] T\n> body\n\n- [ ] task\n1. one\n\n| a | b |\n| - | - |\n| 1 | 2 |\n'));
  });
});
