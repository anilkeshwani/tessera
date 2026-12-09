import { IterMode, type SyntaxNode } from '@lezer/common';
import { GFM, TaskList, parser as baseParser } from '@lezer/markdown';
import { obsidianMarkdown } from '@/editor/syntax/obsidian';
import { CALLOUT_HEADER_RE } from '@/editor/syntax/patterns';
import { customTaskList } from '@/editor/syntax/taskList';
import { ordinalWords } from './normalize';
import { children, collapse, finishSentence, literalPart, parts, readInline, stripEmoji, trimRange, unseenHtmlRanges, wholePart, type Segment, type TextPart } from './segments';
import { DEFAULT_PREP, type PrepOptions, type SpokenUnit, type UnitKind } from './types';

const parser = baseParser.configure([GFM.filter((extension) => extension !== TaskList), customTaskList, obsidianMarkdown]);
const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;
const HAS_WORD = /[\p{L}\p{N}]/u;
const CLIPPER_TEXT = /^(?:share(?: this(?: article)?)?|tweet|print|email|copy link|advertisement|subscribe|sign up|read more|related(?: articles)?|listen to this article|skip to content|(?:source: )?getty images)$/i;
const CLIPPER_CREDIT = /^(?:image credit|photo|photograph|credit):/i;
const CAPTION_CREDIT = /^(?:image|photo|photograph|illustration)(?: credit)?:|(?:\/\s*getty images|\bvia reuters)$/i;
const CODE_LANGUAGE: Readonly<Record<string, string>> = {
  python: 'Python', py: 'Python', javascript: 'JavaScript', js: 'JavaScript', jsx: 'JavaScript',
  typescript: 'TypeScript', ts: 'TypeScript', tsx: 'TypeScript', bash: 'Bash', sh: 'Shell', shell: 'Shell',
  json: 'JSON', yaml: 'YAML', yml: 'YAML', sql: 'SQL', rust: 'Rust', rs: 'Rust', go: 'Go', java: 'Java',
  c: 'C', cpp: 'C++', 'c++': 'C++', html: 'HTML', css: 'CSS', markdown: 'Markdown', md: 'Markdown',
};
const SPECIAL_CODE: Readonly<Record<string, string>> = {
  mermaid: 'Diagram.', base: 'Database view.', dataview: 'Query.', query: 'Query.',
};

type ListItem = { block: number; prefix: string; last?: SpokenUnit };

function isClipperText(display: string, allowCaption: boolean): boolean {
  const text = display.replace(/[\p{P}\s]+$/u, '');
  return CLIPPER_TEXT.test(text) || CLIPPER_CREDIT.test(display) ||
    (allowCaption && text.split(' ').length <= 15 && CAPTION_CREDIT.test(text));
}

/** Reference labels match case-insensitively with whitespace collapsed, as in CommonMark. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
}

function frontmatterTitle(source: string, node: SyntaxNode): TextPart | undefined {
  const cursor = node.cursor(IterMode.IgnoreMounts);
  if (!cursor.firstChild()) return;
  while (cursor.name !== 'FrontmatterContent') if (!cursor.nextSibling()) return;
  // Only a plain one-line `title:` value is read; block scalars and nested maps are left out.
  const content = source.slice(cursor.from, cursor.to);
  const m = /^title:[ \t]*(.*?)[ \t]*$/m.exec(content);
  if (!m || !m[1] || /^[|>]/.test(m[1])) return;
  let from = cursor.from + m.index + m[0].indexOf(m[1], 6);
  let to = from + m[1].length;
  let value = m[1];
  const q = value[0];
  if ((q === '"' || q === "'") && value.length >= 2 && value.endsWith(q)) {
    from++;
    to--;
    value = q === "'" ? value.slice(1, -1).replace(/''/g, "'") : value.slice(1, -1).replace(/\\(["\\])/g, '$1');
  } else value = value.replace(/\s+#.*$/, '');
  const title = { value };
  const range = trimRange(source, { from, to });
  const display = collapse(title.value);
  if (range.from === range.to) return;
  if (collapse(source.slice(range.from, range.to)) === display) return literalPart(source, range);
  return { ...range, display, speech: collapse(stripEmoji(display)) };
}

function cells(row: SyntaxNode): (SyntaxNode | undefined)[] {
  const result: (SyntaxNode | undefined)[] = [];
  let column = 0;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TableDelimiter') {
      if (child.from !== row.from && child.to !== row.to) column++;
    } else if (child.name === 'TableCell') {
      result[column] = child;
    }
  }
  result.length = column + 1;
  return result;
}

function codeLines(source: string, node: SyntaxNode): TextPart[] {
  const lines: TextPart[] = [];
  for (const code of node.getChildren('CodeText')) {
    for (const match of source.slice(code.from, code.to).matchAll(/[^\r\n]+/g)) {
      const from = code.from + match.index;
      const range = trimRange(source, { from, to: from + match[0].length });
      const display = collapse(source.slice(range.from, range.to));
      if (display) lines.push(literalPart(source, range) ?? { ...range, display, speech: '' });
    }
  }
  return lines;
}

function codeLineCount(source: string, node: SyntaxNode): number {
  if (node.name === 'CodeBlock') return source.slice(node.from, node.to).split('\n').length;
  const [opening, closing] = node.getChildren('CodeMark');
  const newline = source.indexOf('\n', opening.to);
  if (newline < 0 || newline >= node.to) return 0;
  const end = closing ? source.lastIndexOf('\n', closing.from - 1) + 1 : node.to;
  const body = source.slice(newline + 1, end);
  return body ? body.split('\n').length - Number(body.endsWith('\n')) : 0;
}

export function prepareNote(source: string, opts?: Partial<PrepOptions>): SpokenUnit[] {
  const options = { ...DEFAULT_PREP, ...opts };
  const root = parser.parse(source).topNode;
  const topBlocks = children(root);
  const unseen = unseenHtmlRanges(source, root);
  const units: SpokenUnit[] = [];
  let nextBlock = 0;

  const articleParagraphs = options.clipperCleanup
    ? topBlocks.filter((node) => node.name === 'Paragraph' && collapse(source.slice(node.from, node.to)).length > 120)
    : [];
  const introEnd = Math.min(topBlocks.find((node) => HEADING.test(node.name))?.from ?? Infinity, articleParagraphs[0]?.from ?? Infinity);
  const articleEnd = articleParagraphs.at(-1)?.to ?? Infinity;
  const references = options.clipperCleanup
    ? new Set(topBlocks.flatMap((node) => {
      const label = node.name === 'LinkReference' ? node.getChild('LinkLabel') : null;
      return label ? [normalizeLabel(source.slice(label.from + 1, label.to - 1))] : [];
    }))
    : new Set<string>();

  function inline(node: SyntaxNode, from = node.from, to = node.to): Segment[] {
    return readInline(source, node, options.readMath, from, to, unseen);
  }

  function add(part: TextPart | undefined, kind: UnitKind, block: number, pauseAfter = 0, prefix = ''): SpokenUnit | undefined {
    if (!part || (kind !== 'cue' && !HAS_WORD.test(part.speech))) return;
    const unit: SpokenUnit = { ...part, speech: prefix + part.speech, kind, block, pauseAfter, index: units.length };
    units.push(unit);
    return unit;
  }

  function prose(node: SyntaxNode, kind: UnitKind, listItem?: ListItem, from = node.from, prefix = ''): void {
    const segments = inline(node, from);
    if (options.clipperCleanup && kind === 'paragraph') {
      const display = collapse(segments.map((segment) => segment.display).join(''));
      if (isClipperText(display, true)) return;
    }
    const block = listItem?.block ?? nextBlock++;
    let last: SpokenUnit | undefined;
    let start = 0;

    function sentences(end: number): void {
      for (const part of parts(segments.slice(start, end))) {
        const unit = add(part, kind, block, 0, listItem?.prefix ?? prefix);
        if (!unit) continue;
        last = unit;
        if (listItem) listItem.prefix = '';
        prefix = '';
      }
    }

    for (const [i, segment] of segments.entries()) {
      if (!segment.cue) continue;
      sentences(i);
      const { from, to, display, speech } = segment;
      last = add({ from, to, display, speech: finishSentence(speech) }, 'cue', block, listItem ? 0 : 350);
      start = i + 1;
    }
    sentences(segments.length);
    if (last) {
      if (listItem) listItem.last = last;
      else last.pauseAfter = Math.max(last.pauseAfter, 350);
    }
  }

  function isNavigation(list: SyntaxNode): boolean {
    if (!options.clipperCleanup || !((Number.isFinite(introEnd) && list.to <= introEnd) || list.from >= articleEnd)) return false;
    const items = list.getChildren('ListItem');
    return items.length >= 4 && items.every((item) => {
      const blocks = children(item).filter((child) => child.name !== 'ListMark');
      const paragraph = blocks[0];
      if (blocks.length !== 1 || paragraph.name !== 'Paragraph') return false;
      const link = paragraph.firstChild;
      if (!link || link.nextSibling || link.from !== paragraph.from || link.to !== paragraph.to) return false;
      if (link.name !== 'Link' && link.name !== 'WikiLink' && link.name !== 'Autolink') return false;
      if (link.name === 'Link' && !link.getChildren('LinkMark').some((mark) => source[mark.from] === '(')) {
        const label = link.getChild('LinkLabel');
        const ref = label && label.to - label.from > 2
          ? source.slice(label.from + 1, label.to - 1)
          : source.slice(link.from + 1, link.getChildren('LinkMark')[1]?.from ?? link.to);
        if (!references.has(normalizeLabel(ref))) return false;
      }
      const display = wholePart(inline(link))?.display;
      return !!display && display.split(' ').length <= 3;
    });
  }

  function list(node: SyntaxNode): void {
    if (isNavigation(node)) return;
    for (const item of node.getChildren('ListItem')) {
      const blocks = children(item);
      const content = blocks.filter((child) => child.name === 'Paragraph' || child.name === 'Task');
      if (options.clipperCleanup && content.length === 1 && blocks.every((child) => child === content[0] || child.name === 'ListMark')) {
        const display = collapse(inline(content[0]).map((segment) => segment.display).join(''));
        if (isClipperText(display, false)) continue;
      }
      const state: ListItem = { block: nextBlock++, prefix: '' };
      const marker = item.getChild('ListMark');
      if (node.name === 'OrderedList' && marker) {
        const number = Number(source.slice(marker.from, marker.to - 1));
        const ordinal = number <= 10 ? ordinalWords(number) : `number ${number}`;
        state.prefix = ordinal[0].toUpperCase() + ordinal.slice(1) + ', ';
      }
      for (const child of blocks) {
        if (child.name === 'Task' && options.taskCues) {
          const status = child.getChild('TaskMarker');
          const mark = status ? source[status.from + 1] : '';
          if (mark === ' ') state.prefix += 'To do: ';
          else if (/^[xX]$/.test(mark)) state.prefix += 'Done: ';
        }
        if (child.name === 'Paragraph' || child.name === 'Task') prose(child, 'list-item', state);
        else walk(child);
      }
      if (state.last) state.last.pauseAfter = Math.max(state.last.pauseAfter, 250);
    }
  }

  function quote(node: SyntaxNode): void {
    const blocks = children(node).filter((child) => child.name !== 'QuoteMark');
    const first = blocks[0];
    if (first?.name === 'Paragraph') {
      const newline = source.indexOf('\n', first.from);
      const end = newline < 0 ? first.to : Math.min(first.to, newline);
      const line = source.slice(first.from, end).trimEnd();
      const header = CALLOUT_HEADER_RE.exec(line);
      if (header) {
        const type = header[1][0].toUpperCase() + header[1].slice(1).toLowerCase();
        const title = header[3] ? wholePart(inline(first, first.from + line.length - header[3].length, end)) : undefined;
        const typeRange = { from: first.from + 2, to: first.from + 2 + header[1].length };
        const part = title && HAS_WORD.test(title.speech)
          ? { ...title, speech: finishSentence(`${type}: ${title.speech}`) }
          : { ...typeRange, display: type, speech: `${type}.` };
        add(part, 'callout-title', nextBlock++, 600);
        if (end < first.to) prose(first, 'quote', undefined, end + 1);
        blocks.shift();
      }
    }
    for (const child of blocks) walk(child, 'quote');
  }

  function table(node: SyntaxNode): void {
    const block = nextBlock++;
    const header = node.getChild('TableHeader');
    const rows = node.getChildren('TableRow');
    const headers = header ? cells(header) : [];
    const columns = headers.length;
    const skip = options.tables === 'skip' || (options.tables === 'auto' && (rows.length > 8 || columns > 5));
    if (skip) {
      const display = [header, ...rows].flatMap((row) => row?.getChildren('TableCell').map((cell) => wholePart(inline(cell))?.display) ?? []).filter(Boolean).join(' ');
      const speech = options.tables === 'skip' ? 'Table skipped.' : `Table with ${rows.length} rows and ${columns} columns, skipped.`;
      add({ from: node.from, to: node.to, display, speech }, 'cue', block, 350);
      return;
    }

    const names = headers.map((cell) => cell ? wholePart(inline(cell))?.speech : undefined);
    for (const row of rows) {
      const values = cells(row).slice(0, columns).flatMap((cell, column) => {
        const part = cell ? wholePart(inline(cell)) : undefined;
        if (!part?.speech) return [];
        const name = names[column];
        return [{ ...part, speech: name ? `${name}: ${part.speech}` : part.speech }];
      });
      if (!values.length) continue;
      add({ from: values[0].from, to: values.at(-1)!.to, display: values.map((value) => value.display).join(' '),
        speech: finishSentence(values.map((value) => value.speech).join('; ')) }, 'table-row', block, 350);
    }
  }

  function code(node: SyntaxNode): void {
    const block = nextBlock++;
    const lines = codeLines(source, node);
    if (options.readCode) {
      const start = units.length;
      for (const line of lines) add(line, 'paragraph', block);
      if (units.length > start) units.at(-1)!.pauseAfter = 350;
      return;
    }
    const info = node.getChild('CodeInfo');
    const raw = info ? source.slice(info.from, info.to).trim() : '';
    const language = raw.split(/\s/, 1)[0].toLowerCase();
    const displayName = CODE_LANGUAGE[language] ?? raw;
    const count = codeLineCount(source, node);
    const length = `${count} ${count === 1 ? 'line' : 'lines'}`;
    const speech = SPECIAL_CODE[language] ?? `Code block, ${displayName ? `${displayName}, ` : ''}${length}.`;
    add({ from: node.from, to: node.to, display: lines.map((line) => line.display).join(' '), speech }, 'cue', block, 350);
  }

  function walk(node: SyntaxNode, kind: 'paragraph' | 'quote' = 'paragraph'): void {
    if (HEADING.test(node.name)) {
      add(wholePart(inline(node)), 'heading', nextBlock++, 600, options.headingCue ? 'Section: ' : '');
      return;
    }
    switch (node.name) {
      case 'Frontmatter':
        if (options.frontmatterTitle) add(frontmatterTitle(source, node), 'title', nextBlock++, 700);
        break;
      case 'Paragraph':
      case 'HTMLBlock': prose(node, kind); break;
      case 'BulletList':
      case 'OrderedList': list(node); break;
      case 'Blockquote': quote(node); break;
      case 'Table': table(node); break;
      case 'FencedCode':
      case 'CodeBlock': code(node); break;
      case 'BlockMath': add(wholePart(inline(node)), kind, nextBlock++, 350); break;
      case 'FootnoteDefinition': {
        const label = node.getChild('FootnoteLabel');
        if (options.readFootnotes && label) {
          prose(node, 'footnote', undefined, node.from, `Footnote ${source.slice(label.from, label.to)}: `);
        }
        break;
      }
      case 'HorizontalRule': {
        const last = units.at(-1);
        if (last) last.pauseAfter = Math.max(last.pauseAfter, 700);
        break;
      }
    }
  }

  for (const node of topBlocks) walk(node);
  return units;
}

export function unitsInRange(units: SpokenUnit[], from: number, to: number): SpokenUnit[] {
  return from < to ? units.filter((unit) => unit.from < to && unit.to > from) : [];
}

export function unitAt(units: SpokenUnit[], offset: number): number {
  let low = 0;
  let high = units.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (units[mid].to > offset) high = mid;
    else low = mid + 1;
  }
  return Math.min(low, units.length - 1);
}

export function sectionRange(source: string, offset: number): { from: number; to: number } | null {
  const headings: { from: number; level: number }[] = [];
  parser.parse(source).iterate({ enter(node) {
    const match = HEADING.exec(node.name);
    if (match) headings.push({ from: node.from, level: Number(match[1]) });
  } });
  const index = headings.findLastIndex((heading) => heading.from <= offset);
  if (index < 0) return null;
  const { from, level } = headings[index];
  const next = headings.find((heading, i) => i > index && heading.level <= level);
  return { from, to: next?.from ?? source.length };
}
