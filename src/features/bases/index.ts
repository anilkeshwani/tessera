import type { Feature } from '@/core/app';
import { setupBases } from './register';

export { renderBaseEmbed, type BaseEmbedOptions } from './embed';
export * from './engine';

export const basesFeature: Feature = {
  id: 'bases',
  name: 'Bases',
  description: 'Database views over notes, stored as .base files and ```base code blocks.',
  defaultOn: true,
  setup: setupBases,
};

/** The feature without the block processor, which the eager stub in `features/lazyFeatures.ts` registers. */
export const basesLazyImpl: Feature = { ...basesFeature, setup: (app) => setupBases(app, { codeBlock: false }) };
