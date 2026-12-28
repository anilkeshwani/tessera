import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange, type StateCommand, type Line } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { parseListLine } from './lists';
import { visualBehavior } from '../live/context';
import { isItalicMarker, italicAround, italicMarkerFor } from './italic';

type Dispatchable = Parameters<StateCommand>[0];

const WRAP_NODES: Record<string, string[]> = {
  '**': ['StrongEmphasis'],
  '*': ['Emphasis'],
  _: ['Emphasis'],
  '~~': ['Strikethrough'],
  '==': ['Highlight'],
  '`': ['InlineCode'],
  '%%': ['Comment'],
  $: ['InlineMath'],
};

function enclosing(state: EditorState, pos: number, names: string[]): SyntaxNode | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 0); n; n = n.parent) {
    if (names.includes(n.name)) return n;
    if (n.name === 'Paragraph' || n.name.startsWith('ATXHeading') || n.name === 'Document') break;
  }
  return null;
}

/**
 * Toggles an inline wrapper such as "**" around each selection, or removes it when present. For italic,
 * `open` is the preferred marker: either one is removed, and intraword text is wrapped in asterisks.
 */
export function toggleWrap(open: string, close = open): StateCommand {
  return ({ state, dispatch }: Dispatchable) => {
    const visual = state.facet(visualBehavior);
    if (visual) return visual.wrap(open, close)({ state, dispatch });
    const names = WRAP_NODES[open] ?? [];
    const italic = isItalicMarker(open) && close === open;
    const tr = state.changeByRange((range) => {
      const node = names.length ? enclosing(state, range.from, names) : null;
      if (node && node.to >= range.to) {
        // Unwrap an existing element around the selection.
        const innerFrom = node.from + open.length;
        const innerTo = node.to - close.length;
        const map = (p: number) => Math.max(node.from, Math.min(p - open.length, innerTo - open.length));
        return {
          changes: [{ from: node.from, to: innerFrom }, { from: innerTo, to: node.to }],
          range: EditorSelection.range(map(range.anchor), map(range.head)),
        };
      }
      const text = state.sliceDoc(range.from, range.to);
      const around: [string, string] = [state.sliceDoc(Math.max(0, range.from - 3), range.from), state.sliceDoc(range.to, range.to + 3)];
      const outside = italic
        ? (['_', '*'] as const).some((m) => italicAround(...around, m))
        : state.sliceDoc(range.from - open.length, range.from) === open && state.sliceDoc(range.to, range.to + close.length) === close;
      if (outside) {
        return {
          changes: [{ from: range.from - open.length, to: range.from }, { from: range.to, to: range.to + close.length }],
          range: EditorSelection.range(range.anchor - open.length, range.head - open.length),
        };
      }
      const inside = italic
        ? (['_', '*'] as const).some((m) => italicAround(text.slice(0, 3).split('').reverse().join(''), text.slice(-3).split('').reverse().join(''), m))
        : text.startsWith(open) && text.endsWith(close);
      if (inside && text.length >= open.length + close.length) {
        return {
          changes: { from: range.from, to: range.to, insert: text.slice(open.length, text.length - close.length) },
          range: EditorSelection.range(range.from, range.to - open.length - close.length),
        };
      }
      let from = range.from;
      let to = range.to;
      if (range.empty) {
        // With no selection, wrap the word under the cursor, like most editors.
        const word = state.wordAt(range.head);
        if (word && word.from < range.head && word.to > range.head) {
          from = word.from;
          to = word.to;
        }
      } else {
        // Keep surrounding whitespace outside the markers.
        const lead = /^\s*/.exec(text)![0].length;
        const trail = /\s*$/.exec(text)![0].length;
        if (lead + trail < text.length) {
          from += lead;
          to -= trail;
        }
      }
      let [head, tail] = [open, close];
      if (italic) head = tail = italicMarkerFor(state.sliceDoc(Math.max(0, from - 2), from), state.sliceDoc(to, to + 2), open);
      return {
        changes: [{ from, insert: head }, { from: to, insert: tail }],
        range: from === to ? EditorSelection.cursor(from + open.length) : EditorSelection.range(from + open.length, to + open.length),
      };
    });
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

function linesOf(state: EditorState): Line[] {
  const out: Line[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
      if (!seen.has(n)) {
        seen.add(n);
        out.push(state.doc.line(n));
      }
    }
  }
  return out;
}

function prefixLines(state: EditorState, dispatch: Dispatchable['dispatch'], fn: (line: Line, index: number, all: Line[]) => ChangeSpec | null): boolean {
  const lines = linesOf(state);
  const changes = lines.map((l, i) => fn(l, i, lines)).filter((c): c is ChangeSpec => c !== null);
  if (!changes.length) return false;
  dispatch(state.update({ changes, userEvent: 'input', scrollIntoView: true }));
  return true;
}

/** Turns lines into bullets, numbers or tasks, or back into paragraphs when they already are. */
export function toggleList(kind: 'bullet' | 'ordered' | 'task'): StateCommand {
  return ({ state, dispatch }) => {
    const lines = linesOf(state).filter((l) => l.text.trim() || linesOf(state).length === 1);
    const items = lines.map((l) => parseListLine(l.text));
    const isKind = (it: ReturnType<typeof parseListLine>) =>
      !!it && (kind === 'task' ? it.task !== null : kind === 'ordered' ? it.ordered && it.task === null : !it.ordered && it.task === null);
    const allKind = items.every(isKind);
    let n = 1;
    const changes: ChangeSpec[] = [];
    lines.forEach((l, i) => {
      const it = items[i];
      const ws = /^[ \t]*/.exec(l.text)![0];
      const markerFrom = l.from + (it ? it.quote.length + it.indent.length : ws.length);
      const markerTo = it ? l.from + it.contentStart : markerFrom;
      let insert: string;
      if (allKind) insert = '';
      else if (kind === 'bullet') insert = '- ';
      else if (kind === 'ordered') insert = `${n++}. `;
      else insert = it && it.task === null && !it.ordered ? `${it.bullet} [ ] ` : '- [ ] ';
      changes.push({ from: markerFrom, to: markerTo, insert });
    });
    dispatch(state.update({ changes, userEvent: 'input', scrollIntoView: true }));
    return true;
  };
}

/** Mod+L: plain line to task, open task to done, done task to open. */
export const cycleChecklist: StateCommand = ({ state, dispatch }) =>
  prefixLines(state, dispatch, (l) => {
    const it = parseListLine(l.text);
    if (!it) {
      const ws = /^[ \t]*/.exec(l.text)![0].length;
      return { from: l.from + ws, insert: '- [ ] ' };
    }
    if (it.task === null) {
      const at = l.from + it.contentStart;
      return { from: at, insert: '[ ] ' };
    }
    const box = l.text.lastIndexOf('[', it.contentStart);
    return { from: l.from + box + 1, to: l.from + box + 2, insert: it.task === ' ' ? 'x' : ' ' };
  });

/** Toggles the task status of the line at `pos` (checkbox clicks in live preview). */
export function toggleTaskAt(state: EditorState, pos: number): ChangeSpec | null {
  const l = state.doc.lineAt(pos);
  const it = parseListLine(l.text);
  if (!it || it.task === null) return null;
  const box = l.text.lastIndexOf('[', it.contentStart);
  return { from: l.from + box + 1, to: l.from + box + 2, insert: it.task === ' ' ? 'x' : ' ' };
}

const HEADING_RE = /^(#{1,6})[ \t]+/;

/** Sets heading level 0 (paragraph) to 6 on every selected line. Setting the current level removes it. */
export function setHeading(level: number): StateCommand {
  return ({ state, dispatch }) =>
    prefixLines(state, dispatch, (l) => {
      const m = HEADING_RE.exec(l.text);
      const cur = m ? m[1].length : 0;
      const target = cur === level ? 0 : level;
      const insert = target ? '#'.repeat(target) + ' ' : '';
      return { from: l.from, to: l.from + (m ? m[0].length : 0), insert };
    });
}

/** Cycles paragraph, H1 ... H6, paragraph. */
export const cycleHeading: StateCommand = ({ state, dispatch }) =>
  prefixLines(state, dispatch, (l) => {
    const m = HEADING_RE.exec(l.text);
    const cur = m ? m[1].length : 0;
    const next = (cur + 1) % 7;
    return { from: l.from, to: l.from + (m ? m[0].length : 0), insert: next ? '#'.repeat(next) + ' ' : '' };
  });

export const toggleBlockquote: StateCommand = ({ state, dispatch }) => {
  const lines = linesOf(state);
  const all = lines.every((l) => /^\s*>/.test(l.text));
  return prefixLines(state, dispatch, (l) => {
    if (all) {
      const m = /^(\s*)>[ \t]?/.exec(l.text)!;
      return { from: l.from + m[1].length, to: l.from + m[0].length };
    }
    return { from: l.from, insert: '> ' };
  });
};

function replaceSelection(state: EditorState, dispatch: Dispatchable['dispatch'], fn: (text: string, range: SelectionRange) => { insert: string; selFrom: number; selTo: number }): boolean {
  const tr = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const r = fn(text, range);
    return { changes: { from: range.from, to: range.to, insert: r.insert }, range: EditorSelection.range(range.from + r.selFrom, range.from + r.selTo) };
  });
  dispatch(state.update(tr, { userEvent: 'input', scrollIntoView: true }));
  return true;
}

/** Block insertions start on their own line. */
function blockPrefix(state: EditorState, pos: number): string {
  const line = state.doc.lineAt(pos);
  if (pos === line.from) return '';
  return '\n';
}

export const insertCodeBlock: StateCommand = ({ state, dispatch }) =>
  replaceSelection(state, dispatch, (text, range) => {
    const pre = blockPrefix(state, range.from);
    const insert = `${pre}\`\`\`\n${text}\n\`\`\``;
    const at = pre.length + 3;
    return { insert, selFrom: at, selTo: at };
  });

export const insertMarkdownLink: StateCommand = ({ state, dispatch }) =>
  replaceSelection(state, dispatch, (text) => {
    if (/^(https?:|mailto:|www\.)\S+$/.test(text.trim())) return { insert: `[](${text.trim()})`, selFrom: 1, selTo: 1 };
    const insert = `[${text}]()`;
    return { insert, selFrom: insert.length - 1, selTo: insert.length - 1 };
  });

export const insertWikilink: StateCommand = ({ state, dispatch }) =>
  replaceSelection(state, dispatch, (text) => ({ insert: `[[${text}]]`, selFrom: 2, selTo: 2 + text.length }));

export function insertCallout(type = 'note'): StateCommand {
  return ({ state, dispatch }) =>
    replaceSelection(state, dispatch, (text, range) => {
      const pre = blockPrefix(state, range.from);
      const body = text ? text.split('\n').map((l) => `> ${l}`).join('\n') : '> ';
      const head = `> [!${type}]`;
      const insert = `${pre}${head}\n${body}`;
      return { insert, selFrom: insert.length, selTo: insert.length };
    });
}

export const insertTable: StateCommand = ({ state, dispatch }) =>
  replaceSelection(state, dispatch, (_text, range) => {
    const pre = blockPrefix(state, range.from) + (range.from > 0 && state.doc.lineAt(range.from).number > 1 && state.doc.line(state.doc.lineAt(range.from).number - 1).text.trim() ? '\n' : '');
    const insert = `${pre}|  |  |\n| --- | --- |\n|  |  |\n`;
    return { insert, selFrom: pre.length + 2, selTo: pre.length + 2 };
  });

export const insertHorizontalRule: StateCommand = ({ state, dispatch }) =>
  replaceSelection(state, dispatch, (_t, range) => {
    const pre = blockPrefix(state, range.from);
    const insert = `${pre}\n---\n`;
    return { insert, selFrom: insert.length, selTo: insert.length };
  });

/** Inserts the next numeric footnote reference and appends its definition at the end of the note. */
export const insertFootnote: StateCommand = ({ state, dispatch }) => {
  const text = state.doc.toString();
  let max = 0;
  for (const m of text.matchAll(/\[\^(\d+)\]/g)) max = Math.max(max, Number(m[1]));
  const id = max + 1;
  const pos = state.selection.main.head;
  const tail = text.endsWith('\n') ? '' : '\n';
  const def = `${tail}\n[^${id}]: `;
  const end = state.doc.length;
  dispatch(state.update({
    changes: [{ from: pos, insert: `[^${id}]` }, { from: end, insert: def }],
    selection: EditorSelection.cursor(end + `[^${id}]`.length + def.length),
    scrollIntoView: true,
    userEvent: 'input',
  }));
  return true;
};

/** Inserts text at each cursor, replacing selections. */
export function insertText(text: string): StateCommand {
  return ({ state, dispatch }) => {
    dispatch(state.update(state.replaceSelection(text), { userEvent: 'input', scrollIntoView: true }));
    return true;
  };
}
