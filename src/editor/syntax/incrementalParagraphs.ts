import { Tree, type Input, type TreeFragment } from '@lezer/common';
import type { MarkdownConfig } from '@lezer/markdown';
import { DocInput } from '@codemirror/language';
import { LARGE_PARAGRAPH_CHARS } from './large_paragraph';

function ordinaryLine(input: Input, from: number): boolean {
  let next: number;
  if (input instanceof DocInput) {
    const line = input.doc.lineAt(from);
    if (from - line.from < 2 || !/^[a-zA-Z]/.test(input.read(line.from, line.from + 1))) return false;
    next = Math.min(input.length, line.to + 1);
  } else {
    const prefix = input.read(Math.max(0, from - 128), from);
    const newline = prefix.lastIndexOf('\n');
    if (newline < 0 || !/^[a-zA-Z][^\n]+$/.test(prefix.slice(newline + 1))) return false;
    const suffix = input.read(from, Math.min(input.length, from + 128));
    const end = suffix.indexOf('\n');
    if (end < 0) return from + suffix.length === input.length;
    next = from + end + 1;
  }
  // Word edits can change the cell count of a potential table header.
  const prefix = input.read(next, Math.min(input.length, next + 128));
  const newline = prefix.indexOf('\n');
  const content = (newline < 0 ? prefix : prefix.slice(0, newline)).trimStart();
  return content ? !/^[>|:=-]/.test(content) : newline >= 0 || next + prefix.length === input.length;
}

function resize(tree: Tree, from: number, to: number, delta: number): Tree | null {
  if (tree.type.name === 'Paragraph' && !tree.children.length && tree.length + delta > LARGE_PARAGRAPH_CHARS) {
    return new Tree(tree.type, [], [], tree.length + delta, tree.propValues);
  }
  if (tree.children.length > 256) return null;
  const index = tree.children.findIndex((child, i) => tree.positions[i] < from && tree.positions[i] + child.length >= to);
  if (index < 0 || !(tree.children[index] instanceof Tree)) return null;
  const start = tree.positions[index];
  const child = resize(tree.children[index] as Tree, from - start, to - start, delta);
  if (!child) return null;
  const children = tree.children.slice();
  children[index] = child;
  return new Tree(tree.type, children, tree.positions.map((pos, i) => i > index ? pos + delta : pos), tree.length + delta, tree.propValues);
}

function edit(tree: Tree, previous: Input, input: Input, fragments: readonly TreeFragment[]): Tree | null {
  if (fragments.length !== 2 || fragments.some(fragment => fragment.tree !== tree)) return null;
  const [before, after] = fragments;
  if (before.from !== 0 || before.offset || after.to !== input.length || after.to + after.offset !== previous.length) return null;
  const from = before.to, to = after.from + after.offset, end = after.from;
  if (from > to || from > end || Math.max(to - from, end - from) > 256) return null;
  if (/[^a-zA-Z0-9]/.test(previous.read(from, to)) || /[^a-zA-Z0-9]/.test(input.read(from, end))) return null;
  if (!ordinaryLine(input, from)) return null;
  return resize(tree, from, to, input.length - previous.length);
}

/** Reuses oversized plain paragraphs for word edits; structural edits use the Markdown parser. */
export function incrementalParagraphs(): MarkdownConfig {
  let tree: Tree | undefined, previous: Input | undefined;
  return { wrap(inner, input, fragments, ranges) {
    if (input.length <= LARGE_PARAGRAPH_CHARS) { tree = undefined; previous = undefined; return inner; }
    const fast = tree && previous && tree.length === previous.length && ranges.length === 1 && ranges[0].from === 0 && ranges[0].to === input.length
      ? edit(tree, previous, input, fragments) : null;
    return {
      get parsedPos() { return fast ? input.length : inner.parsedPos; },
      get stoppedAt() { return fast ? null : inner.stoppedAt; },
      stopAt(pos) { if (!fast) inner.stopAt(pos); },
      advance() {
        const result = fast ?? inner.advance();
        if (result) { tree = result; previous = input; }
        return result;
      },
    };
  } };
}
