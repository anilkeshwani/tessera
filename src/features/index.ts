import type { Feature } from '@/core/app';
import { basesFeature } from './bases';
import { canvasFeature } from './canvas';
import { CORE_FEATURES } from './core';
import { graphFeature } from './graph';
import { workflowFeatures } from './workflow';

/** Every built-in feature, in setup order. */
export const FEATURES: Feature[] = [...CORE_FEATURES, graphFeature, canvasFeature, basesFeature, ...workflowFeatures];
