import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXTENSION_NOTICES } from '../../scripts/vite_drawio_plugin.mjs';

describe('extensions bundle notices', () => {
  const dir = join(process.cwd(), 'scripts/drawio_notices');

  it('ships the ELK license text and the source pointers beside extensions.min.js', () => {
    expect(Object.values(EXTENSION_NOTICES).sort()).toEqual(['js/elk/LICENSE.md', 'js/extensions.NOTICE.txt']);
    for (const name of Object.keys(EXTENSION_NOTICES)) expect(existsSync(join(dir, name)), name).toBe(true);
    expect(readFileSync(join(dir, 'elk-LICENSE.md'), 'utf8')).toBe(readFileSync(join(process.cwd(), 'node_modules/elkjs/LICENSE.md'), 'utf8'));
    const notice = readFileSync(join(dir, 'extensions-NOTICE.txt'), 'utf8');
    for (const pointer of ['https://github.com/eclipse/elk', 'https://github.com/mjwybrow/adaptagrams', 'libavoid-js/LICENSE', 'v32.8.3.tar.gz']) expect(notice).toContain(pointer);
  });
});
