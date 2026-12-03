import type { Feature } from '@/core/app';
import '@/styles/panes.css';
import { backlinksFeature } from './backlinks';
import { bookmarksFeature } from './bookmarks';
import { footnotesFeature } from './footnotes';
import { outgoingLinksFeature } from './outgoing';
import { outlineFeature } from './outline';
import { propertiesFeature } from './properties';
import { searchFeature } from './search';
import { tagsFeature } from './tags';

export { BacklinksInDocument } from './backlinks';
export { bookmarkSearch, isBookmarked, toggleBookmark } from './bookmarks';

/** Sidebar pane features: search, bookmarks (left); backlinks, outgoing links, tags, outline, properties, footnotes (right). */
export const paneFeatures: Feature[] = [
  searchFeature,
  bookmarksFeature,
  backlinksFeature,
  outgoingLinksFeature,
  tagsFeature,
  outlineFeature,
  propertiesFeature,
  footnotesFeature,
];
