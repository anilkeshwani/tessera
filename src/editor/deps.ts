/**
 * Imports from modules other agents own. Funneling them through one file keeps the seams in
 * one place for tests (vi.mock) and the standalone e2e fixture (alias fakes).
 */
export { fuzzyMatch } from '@/core/search/fuzzy';
export { parseLinktext, resolveSubpath } from '@/core/links';
export { updateFrontmatter } from '@/core/frontmatter';

// Feature modules are loaded on first use so the editor bundle does not pull them in.
export const loadBases = () => import('@/features/bases');
export const loadCanvas = () => import('@/features/canvas');
export const loadPanes = () => import('@/features/panes');
