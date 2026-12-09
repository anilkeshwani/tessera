import { readDiagram } from '@/features/diagrams/model/reader';
import { parseMarkdown } from './parse';
import type { FileCache, LinkRef } from './types';

const ZERO = { start: 0, end: 0, line: 0 };
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

export function parseDiagramLink(value: string): LinkRef | undefined {
  if (value.startsWith('[[')) {
    const ref = parseMarkdown(value).links[0];
    if (ref?.original === value && !SCHEME.test(ref.path)) return { ...ref, pos: ZERO };
    return;
  }
  const path = value.trim();
  if (!path || SCHEME.test(path) || /^[/\\#]|[/\\]$|\[\[|[\r\n]/.test(path)) return;
  return { path, subpath: '', original: value, embed: false, markdown: false, pos: ZERO };
}

export function parseDiagram(text: string): FileCache {
  const out: FileCache = {
    links: [], embeds: [], headings: [], tags: [], blocks: {}, tasks: [], sections: [], footnotes: [], wordCount: 0, charCount: 0,
  };
  const diagram = readDiagram(text);
  if ('error' in diagram) {
    out.diagramIncomplete = true;
    return out;
  }
  for (const page of diagram.pages) {
    for (const cell of page.cells) {
      if (!cell.link) continue;
      const ref = parseDiagramLink(cell.link);
      if (!ref) continue;
      const label = cell.labelText.length > 80 ? /^.{0,80}/su.exec(cell.labelText)![0] : cell.labelText;
      ref.diagram = { pageId: page.id, pageIndex: page.index, pageName: page.name, cellId: cell.id, label };
      out.links.push(ref);
    }
  }
  return out;
}
