import { readDiagram } from '@/features/diagrams/model/reader';

/**
 * The searchable text of a diagram: each page name, then the plain text of each shape label and
 * tooltip on it, one per line. Returns null for a file the reader rejects, which then has no text.
 */
export function diagramSearchText(xml: string): string | null {
  const doc = readDiagram(xml);
  if ('error' in doc) return null;
  const lines: string[] = [];
  for (const page of doc.pages) {
    if (page.name) lines.push(page.name);
    for (const cell of page.cells) {
      if (cell.isLayer) continue;
      const label = cell.labelText.trim();
      if (label) lines.push(label);
      const tooltip = cell.attrs.tooltip?.trim();
      if (tooltip) lines.push(tooltip);
    }
  }
  return lines.join('\n');
}
