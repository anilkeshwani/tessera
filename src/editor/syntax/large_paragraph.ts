import type { MarkdownConfig } from '@lezer/markdown';

/** Paragraph size in characters above which inline parsing is skipped. */
export const LARGE_PARAGRAPH_CHARS = 50_000;

/**
 * Lezer reuses parse work only between blocks, so every edit in one huge paragraph re-parses all of its
 * inline content (about 100 ms per key at 1 MB). An oversized paragraph becomes a plain Paragraph node
 * without inline children; shorter paragraphs parse as before. Runs after the other leaf parsers so setext
 * headings, tables, tasks and link references still claim their blocks first.
 */
export const largeParagraph: MarkdownConfig = {
  parseBlock: [
    {
      name: 'LargeParagraph',
      after: 'SetextHeading',
      leaf: () => ({
        nextLine: () => false,
        finish(cx, leaf) {
          if (leaf.content.length <= LARGE_PARAGRAPH_CHARS) return false;
          cx.addLeafElement(leaf, cx.elt('Paragraph', leaf.start, leaf.start + leaf.content.length));
          return true;
        },
      }),
    },
  ],
};
