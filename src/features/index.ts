import type { Feature } from '@/core/app';
import '@/styles/customize.css';
import { CORE_FEATURES } from './core';
import { snippetsFeature } from './customize/snippets';
import { themesFeature } from './customize/themes';
import {
  agentLazyFeature,
  attachmentsLazyFeature,
  audioLazyFeature,
  backlinksLazyFeature,
  basesLazyFeature,
  bookmarksLazyFeature,
  canvasLazyFeature,
  diagramsLazyFeature,
  composerLazyFeature,
  dailyLazyFeature,
  footnotesLazyFeature,
  gitLazyFeature,
  homeLazyFeature,
  importExportLazyFeature,
  obsidianImportLazyFeature,
  encryptionLazyFeature,
  outgoingLazyFeature,
  outlineLazyFeature,
  pdfLazyFeature,
  tasksLazyFeature,
  pluginsLazyFeature,
  propertiesLazyFeature,
  randomNoteLazyFeature,
  recoveryLazyFeature,
  searchLazyFeature,
  slidesLazyFeature,
  syncLazyFeature,
  tagsLazyFeature,
  templatesLazyFeature,
  uniqueNoteLazyFeature,
  webViewerLazyFeature,
  workspacesLazyFeature,
  graphLazyFeature,
  readAloudLazyFeature,
} from './lazyFeatures';
import { remoteFeature } from './remote';
import { terminalFeature } from './terminal';
import { uriFeature } from './workflow/uri';

declare const __SHELL__: 'web' | 'electron' | 'capacitor';

/**
 * Every built-in feature, in setup order. Panes, Bases, canvas, sync, the workflow features
 * (except the URI handler) and plugins are lazy stubs that load their code on first use; see
 * `lazyFeature.tsx`. The real features are still exported from their directories.
 */
export const FEATURES: Feature[] = [
  ...CORE_FEATURES,
  homeLazyFeature,
  pdfLazyFeature,
  attachmentsLazyFeature,
  searchLazyFeature,
  // A constant per build, so web and mobile bundles drop the Git feature entirely.
  ...(__SHELL__ === 'electron' ? [gitLazyFeature(), remoteFeature, terminalFeature, agentLazyFeature()] : []),
  bookmarksLazyFeature,
  backlinksLazyFeature,
  outgoingLazyFeature,
  tagsLazyFeature,
  outlineLazyFeature,
  tasksLazyFeature,
  propertiesLazyFeature,
  footnotesLazyFeature,
  graphLazyFeature,
  canvasLazyFeature,
  diagramsLazyFeature,
  basesLazyFeature,
  dailyLazyFeature,
  templatesLazyFeature,
  uniqueNoteLazyFeature,
  composerLazyFeature,
  randomNoteLazyFeature,
  recoveryLazyFeature,
  workspacesLazyFeature,
  slidesLazyFeature,
  audioLazyFeature,
  readAloudLazyFeature,
  webViewerLazyFeature,
  importExportLazyFeature,
  uriFeature,
  // Themes first: they create the style container the snippets use.
  themesFeature,
  snippetsFeature,
  pluginsLazyFeature,
  obsidianImportLazyFeature,
  encryptionLazyFeature,
  syncLazyFeature,
];
