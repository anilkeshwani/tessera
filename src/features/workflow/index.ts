import type { Feature } from '@/core/app';
import '@/styles/workflow.css';
import { audioRecorderFeature } from './audio';
import { dailyNotesFeature } from './daily';
import { noteComposerFeature } from './composer';
import { importExportFeature } from './importexport';
import { randomNoteFeature } from './random';
import { fileRecoveryFeature } from './recovery';
import { slidesFeature } from './slides';
import { templatesFeature } from './templates';
import { uniqueNoteFeature } from './unique';
import { uriFeature } from './uri';
import { webViewerFeature } from './webviewer';
import { workspacesFeature } from './workspaces';

/** Note-workflow features: daily notes, templates, composer, recovery, slides and the rest. */
export const workflowFeatures: Feature[] = [
  dailyNotesFeature,
  templatesFeature,
  uniqueNoteFeature,
  noteComposerFeature,
  randomNoteFeature,
  fileRecoveryFeature,
  workspacesFeature,
  slidesFeature,
  audioRecorderFeature,
  webViewerFeature,
  importExportFeature,
  uriFeature,
];
