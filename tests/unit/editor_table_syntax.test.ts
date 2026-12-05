import { expect, it } from 'vitest';
import { parser, GFM, Table } from '@lezer/markdown';
import type { Tree } from '@lezer/common';
import { obsidianMarkdown } from '@/editor/syntax/obsidian';
import { cachedTableSyntax } from '@/editor/live/tableSyntax';

const baseline = parser.configure([GFM, obsidianMarkdown]);
const cached = parser.configure([...GFM.filter(extension => extension !== Table), obsidianMarkdown, cachedTableSyntax()]);
function nodes(tree: Tree) {
  const out: string[] = []; tree.iterate({ enter: n => { out.push(`${n.name}:${n.from}:${n.to}`); } }); return out;
}
it.each([
  '| A | B |\n| :-- | --: |\n| **bold** | [[Note\\|alias]] |\n| `x\\|y` | [ ] yes |',
  'Before\n\n| A | B |\n| --- | --- |\n| #tag $x$ [^ref] | ==hi== |\n\nAfter',
  '> | A | B |\n> | --- | --- |\n> | 1 | *two* |',
  '- | A | B |\n  | --- | --- |\n  | 1 | 2 |',
  '- > | A | B |\n  > | --- | --- |\n  > | value | other |',
  '> - > | A | B |\n>   > | --- | --- |\n>   > | value | other |',
  '| A | B |\n| --- | --- |\n||\n| one |\n| too | many | cells |',
  'A | B\n---|---\nfirst | second',
  'Paragraph\nA | B\n---|---\n1 | 2',
  '| A | B |\n| --- | --- |\n| \u00a0A\u00a0 | B\\  |',
  '| A\n|---\n| B',
  '|\n| --- |\n| B |',
  '> > | A | B |\n> > | --- | --- |\n> > | 1 | 2 |\n\nEnd',
])('preserves the standard table syntax tree: %s', text => {
  expect(nodes(cached.parse(text))).toEqual(nodes(baseline.parse(text)));
  expect(nodes(cached.parse('Above\n\n' + text))).toEqual(nodes(baseline.parse('Above\n\n' + text)));
});
it('reuses row syntax after edits without dropping inline nodes', () => {
  const rows = Array.from({ length: 500 }, (_, r) => '| ' + Array.from({ length: 20 }, (_, c) => `**R${r} C${c}**`).join(' | ') + ' |');
  const text = '| ' + Array(20).fill('H').join(' | ') + ' |\n| ' + Array(20).fill('---').join(' | ') + ' |\n' + rows.join('\n');
  cached.parse(text);
  const changed = text.replace('**R0 C0**', '**Edited**');
  expect(nodes(cached.parse(changed))).toEqual(nodes(baseline.parse(changed)));
});
