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
