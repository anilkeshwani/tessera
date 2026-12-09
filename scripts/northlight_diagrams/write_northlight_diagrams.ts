// Writes the Northlight diagrams next to this script:
//   npx vite-node scripts/northlight_diagrams/write_northlight_diagrams.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { northlightDiagramFiles } from './northlight_diagrams';

const here = dirname(fileURLToPath(import.meta.url));
for (const [path, xml] of Object.entries(northlightDiagramFiles())) {
  mkdirSync(dirname(join(here, path)), { recursive: true });
  writeFileSync(join(here, path), xml);
  console.log(`wrote ${path}`);
}
