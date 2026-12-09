import { readDiagram } from './reader';

/**
 * How big a diagram the editor and embeds open without asking. A compressed page is a few bytes
 * that can inflate to gigabytes, and in a browser the frame may share the app's renderer process, so
 * the app checks first. The limits sit well above the 10,000-shape benchmark diagram (about 4 MB).
 */
export const OPEN_LIMITS = { maxText: 32 * 1024 * 1024, maxInflated: 32 * 1024 * 1024, maxCells: 50_000 };

/** Why the diagram should not be opened without asking, or null when it is within the limits. */
export function diagramTooLarge(text: string, limits = OPEN_LIMITS): string | null {
  if (text.length > limits.maxText) return `The file holds ${mb(text.length)} of text; diagrams open up to ${mb(limits.maxText)}.`;
  // Inline pages are counted cheaply; compressed ones go through the bounded reader.
  if (!/<diagram\b[^>]*>\s*[^<\s]/.test(text)) {
    let cells = 0;
    for (const re = /<mxCell\b/g; re.exec(text); ) if (++cells > limits.maxCells) return `The diagram has more than ${limits.maxCells.toLocaleString('en-US')} shapes and connectors.`;
    return null;
  }
  const doc = readDiagram(text, limits);
  if (!('error' in doc)) return null;
  if (doc.error === 'inflated-too-large') return `Its compressed pages expand to more than ${mb(limits.maxInflated)}.`;
  if (doc.error === 'too-many-cells') return `The diagram has more than ${limits.maxCells.toLocaleString('en-US')} shapes and connectors.`;
  if (doc.error === 'too-large') return doc.message;
  // A file the reader cannot parse is left to the engine, which reports its own error.
  return null;
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
