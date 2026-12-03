import type { Feature } from '@/core/app';
import { basesFeature } from './bases';
import { canvasFeature } from './canvas';
import { CORE_FEATURES } from './core';
import { customizeFeatures } from './customize';
import { graphFeature } from './graph';
import { paneFeatures } from './panes';
import { syncFeature } from './sync';
import { workflowFeatures } from './workflow';

/** Every built-in feature, in setup order. */
export const FEATURES: Feature[] = [...CORE_FEATURES, ...paneFeatures, graphFeature, canvasFeature, basesFeature, ...workflowFeatures, ...customizeFeatures, syncFeature];
