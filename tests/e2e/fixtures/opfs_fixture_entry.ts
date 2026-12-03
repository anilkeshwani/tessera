import { OpfsFS, opfsAvailable } from '../../../src/core/fs/opfs';

/** Bundled by platform_opfs.spec.ts; exposes OpfsFS to the page without needing the full app shell. */
(window as unknown as { __tessera: unknown }).__tessera = { OpfsFS, opfsAvailable };
