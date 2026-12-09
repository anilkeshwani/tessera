/** The frame methods of every area module, merged into the bridge's API. */
import type { AreaApis } from '../protocolAreas';
import { tablesApi } from './tables';
import { documentApi } from './document';
import { cellDataApi } from './cellData';
import { geometryApi } from './geometry';
import { styleSourceApi } from './styleSource';
import { exportsApi } from './exports';
import { librariesApi } from './libraries';
import { richTextApi } from './richText';
import { mermaidEditApi } from './mermaidEdit';

export const areaApis: AreaApis = {
  ...tablesApi,
  ...documentApi,
  ...cellDataApi,
  ...geometryApi,
  ...styleSourceApi,
  ...exportsApi,
  ...librariesApi,
  ...richTextApi,
  ...mermaidEditApi,
};
