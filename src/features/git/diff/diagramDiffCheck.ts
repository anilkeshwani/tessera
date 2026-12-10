import type { App } from '@/core/app';
import type { OpenDiffSpec } from '../api';

/** One diagram file whose two sides the diagram diff can read: a single-path diff of a `.drawio` or `.dio`. */
export function isDiagramDiff(app: App, spec: OpenDiffSpec | null): spec is OpenDiffSpec {
  const paths = spec?.request.paths;
  return !!spec && !spec.text && paths?.length === 1 && /\.(drawio|dio)$/i.test(paths[0]) && hasDiagramView(app);
}

/** The diagrams feature can be turned off; the text diff is then the only view of the file. */
const hasDiagramView = (app: App) => !!(app.workspace as { viewDef?(type: string): unknown }).viewDef?.('diagram');
