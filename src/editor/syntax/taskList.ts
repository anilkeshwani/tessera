import { tags as t } from '@lezer/highlight';
import type { BlockContext, LeafBlock, LeafBlockParser, MarkdownConfig } from '@lezer/markdown';

// GFM accepts only `[ ]` and `[x]`. Any single character is a task status here, as in reading view.
const TASK_RE = /^\[[^\]\n]\][ \t]/;

class TaskParser implements LeafBlockParser {
  nextLine(): boolean {
    return false;
  }
  finish(cx: BlockContext, leaf: LeafBlock): boolean {
    cx.addLeafElement(leaf, cx.elt('Task', leaf.start, leaf.start + leaf.content.length, [
      cx.elt('TaskMarker', leaf.start, leaf.start + 3),
      ...cx.parser.parseInline(leaf.content.slice(3), leaf.start + 3),
    ]));
    return true;
  }
}

/** Task list items with custom statuses such as `[?]`, `[-]` and `[/]`. Replaces GFM's TaskList. */
export const customTaskList: MarkdownConfig = {
  defineNodes: [{ name: 'Task', block: true, style: t.list }, { name: 'TaskMarker', style: t.atom }],
  parseBlock: [{
    name: 'TaskList',
    leaf: (cx, leaf) => TASK_RE.test(leaf.content) && cx.parentType().name === 'ListItem' ? new TaskParser() : null,
    after: 'SetextHeading',
  }],
};
