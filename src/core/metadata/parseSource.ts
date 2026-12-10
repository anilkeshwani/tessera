import { parseSource as parseNoteOrCanvas } from './canvasLinks';
import { parseDiagram } from './diagramLinks';
import { DIAGRAM_MARKER } from './sourceFormat';

export function parseSource(text: string) {
  return text.startsWith(DIAGRAM_MARKER) ? parseDiagram(text.slice(DIAGRAM_MARKER.length)) : parseNoteOrCanvas(text);
}
