/**
 * Imports from modules other agents own. Funneling them through one file keeps the seams in
 * one place for tests (vi.mock) and the standalone e2e fixture (alias fakes).
 */
export { fuzzyMatch } from '@/core/search/fuzzy';
export { headingKey, headingSectionPos, parseLinktext, resolveSubpath } from '@/core/links';
export { parseMarkdown } from '@/core/metadata/parse';
export { updateFrontmatter } from '@/core/frontmatter';

// Dynamic imports keep the editor free of static edges to these features. They do not split the
// bundle while `src/features/index.ts` imports the same modules statically for FEATURES.
export const loadBases = () => import('@/features/bases');
export const loadCanvas = () => import('@/features/canvas');
export const loadDiagramEmbed = () => import('@/features/diagrams/embed');
export const loadPanes = () => import('@/features/panes');
