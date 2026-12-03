import type { Feature } from '@/core/app';
import '@/styles/customize.css';
import { obsidianImportFeature } from './obsidianImport';
import { pluginsFeature } from './plugins';
import { snippetsFeature } from './snippets';
import { themesFeature } from './themes';

/** Themes, CSS snippets, plugins and the Obsidian settings import, in setup order (themes first: they create the style container). */
export const customizeFeatures: Feature[] = [themesFeature, snippetsFeature, pluginsFeature, obsidianImportFeature];
