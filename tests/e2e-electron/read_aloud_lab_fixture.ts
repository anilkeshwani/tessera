import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from './electron_harness';

/** A folder with the lab's layout whose environment runs the fake helper with this Node. */
export function fixtureLab(root: string): string {
  const lab = join(root, 'lab');
  mkdirSync(join(lab, 'helper'), { recursive: true });
  writeFileSync(join(lab, 'helper', 'tts_helper.py'), '');
  copyFileSync(join(ROOT, 'tests/fixtures/readAloud/fake_helper.mjs'), join(lab, 'fake_helper.mjs'));
  for (const env of ['notorch', 'mlx']) {
    mkdirSync(join(lab, 'env', env, 'bin'), { recursive: true });
    writeFileSync(join(lab, 'env', env, 'pyvenv.cfg'), `home = ${dirname(process.execPath)}\n`);
    // Arguments: -u script --engine NAME --model-dir DIR --id ENGINE_ID; the fake helper takes the id.
    const python = join(lab, 'env', env, 'bin', 'python');
    writeFileSync(python, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${process.execPath}" "${join(lab, 'fake_helper.mjs')}" "$8"\n`);
    chmodSync(python, 0o755);
  }
  for (const dir of ['phonon-31m-en', 'phonon-voices', 'kokoro-82m-bf16']) {
    mkdirSync(join(lab, 'models', dir), { recursive: true });
    writeFileSync(join(lab, 'models', dir, 'weights.bin'), 'x'.repeat(1000));
    writeFileSync(join(lab, 'models', `${dir}.manifest.json`), JSON.stringify([{ file: 'weights.bin', size: 1000 }]));
  }
  return lab;
}
