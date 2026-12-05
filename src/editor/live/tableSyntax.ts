import { Tree } from '@lezer/common';
import { Table, type BlockContext, type Element, type LeafBlock, type LeafBlockParser, type Line, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown';
import { splitRow } from '../logic/tableModel';

/** Each editor owns this bounded cache because Lezer otherwise reparses every cell in a changed table. */
export function cachedTableSyntax(): MarkdownConfig {
  const rows = new Map<string, Tree>();
  let rowParser: MarkdownParser | undefined;
  let chars = 0;
  const hasPipe = (text: string) => text.includes('|') && /(?:^|[^\\])(?:\\\\)*\|/.test(text);
  const delimiter = (text: string) => /^(?:\s*>)*\s*\|?\s*:?-+:?\s*\|(?:\s*:?-+:?\s*\|)*\s*(?::?-+:?\s*)?$/.test(text);
  const count = (text: string) => /^\s*\|\s*$/.test(text) ? 0 : splitRow(text).length;

  const parseRow = (cx: BlockContext, line: Line): boolean => {
    const text = line.text, children: Element[] = [];
    let start = 0;
    const cell = (end: number) => {
      let from = start, to = end;
      while (from < to && /[ \t]/.test(text[from])) from++;
      while (to > from && /[ \t]/.test(text[to - 1])) {
        let slashes = 0; for (let i = to - 2; i >= from && text[i] === '\\'; i--) slashes++;
        if (slashes % 2) break;
        to--;
      }
      if (from < to) children.push(cx.elt('TableCell', from, to, cx.parser.parseInline(text.slice(from, to), from)));
    };
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] !== '|') continue;
      cell(i); children.push(cx.elt('TableDelimiter', i, i + 1)); start = i + 1;
    }
    cell(text.length);
    cx.addElement(cx.elt('TableRow', 0, text.length, children)); cx.nextLine(); return true;
  };
  const row = (cx: BlockContext, text: string, from: number, header = false): Element => {
    let tree = rows.get(text);
    if (tree) rows.delete(text);
    else {
      rowParser ??= cx.parser.configure({ remove: ['Table'], parseBlock: [{ name: 'CachedTableRow', before: 'LinkReference', parse: parseRow }] });
      tree = rowParser.parse(text).topNode.firstChild!.toTree(); chars += text.length;
    }
    rows.set(text, tree);
    while (rows.size > 2048 || chars > 2_000_000) { const key = rows.keys().next().value!; chars -= key.length; rows.delete(key); }
    if (header) tree = new Tree(cx.parser.nodeSet.types.find(type => type.name === 'TableHeader')!, tree.children, tree.positions, tree.length);
    return cx.elt(tree, from);
  };

  class TableParser implements LeafBlockParser {
    elements: Element[] | null = null;
    checked = false;
    nextLine(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
      const text = line.text.slice(line.pos), from = cx.lineStart + line.pos;
      if (!this.checked) {
        this.checked = true;
        if (delimiter(text) && count(leaf.content) === count(text)) this.elements = [row(cx, leaf.content, leaf.start, true), cx.elt('TableDelimiter', from, from + text.length)];
      } else if (this.elements) this.elements.push(row(cx, text, from));
      return false;
    }
    finish(cx: BlockContext, leaf: LeafBlock): boolean {
      if (!this.elements) return false;
      cx.addLeafElement(leaf, cx.elt('Table', leaf.start, leaf.start + leaf.content.length, this.elements)); return true;
    }
  }
  return { defineNodes: Table.defineNodes, parseBlock: [{
    name: 'Table',
    leaf: (_cx, leaf) => hasPipe(leaf.content) ? new TableParser() : null,
    endLeaf(cx, line, leaf) {
      if (leaf.parsers.some(parser => parser instanceof TableParser) || !hasPipe(line.text.slice(line.basePos))) return false;
      const next = cx.peekLine().replace(/^[ \t]*(?:>[ \t]*)*/, '');
      return delimiter(next) && count(line.text.slice(line.basePos)) === count(next);
    },
    before: 'SetextHeading',
  }] };
}
