import { chmodSync, copyFileSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './electron_harness';

/** A folder with the lab's layout whose environment runs the fake helper with this Node. */
export function fixtureLab(folder: string): string {
  // Real paths: the helper's sandbox matches resolved paths, and temp folders often sit behind a link.
  const root = realpathSync(folder);
  const lab = join(root, 'lab');
  mkdirSync(join(lab, 'helper'), { recursive: true });
  writeFileSync(join(lab, 'helper', 'tts_helper.py'), '');
  // A CPython-like prefix whose interpreter is a Node script running the fake helper. The app's
  // sandbox admits this Node only through TESSERA_VOICE_LAB_TEST_RUNTIME (see LAB_TEST_ENV).
  const prefix = join(root, 'cpython');
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  mkdirSync(join(prefix, 'lib', 'python3.13'), { recursive: true });
  writeFileSync(join(prefix, 'lib', 'python3.13', 'os.py'), '');
  const interpreter = join(prefix, 'bin', 'python3.13');
  // The helper reads only its model folders, its interpreter and the app's helper code, so the fake
  // helper sits inside the interpreter's prefix.
  copyFileSync(join(ROOT, 'tests/fixtures/readAloud/fake_helper.mjs'), join(prefix, 'lib', 'fake_helper.mjs'));
  // Arguments: -u script --engine NAME --model-dir DIR --id ENGINE_ID; the fake helper takes the id.
  const helper = pathToFileURL(join(prefix, 'lib', 'fake_helper.mjs')).href;
  writeFileSync(interpreter, `#!${process.execPath}\nconst id = process.argv[process.argv.indexOf('--id') + 1];\nprocess.argv = [process.argv[0], process.argv[1], id];\nimport(${JSON.stringify(helper)});\n`);
  chmodSync(interpreter, 0o755);
  for (const env of ['notorch', 'mlx']) {
    mkdirSync(join(lab, 'env', env, 'bin'), { recursive: true });
    writeFileSync(join(lab, 'env', env, 'pyvenv.cfg'), `home = ${join(prefix, 'bin')}\n`);
    symlinkSync(interpreter, join(lab, 'env', env, 'bin', 'python'));
  }
  for (const dir of ['phonon-31m-en', 'phonon-voices', 'kokoro-82m-bf16']) {
    mkdirSync(join(lab, 'models', dir), { recursive: true });
    writeFileSync(join(lab, 'models', dir, 'weights.bin'), 'x'.repeat(1000));
    writeFileSync(join(lab, 'models', `${dir}.manifest.json`), JSON.stringify([{ file: 'weights.bin', size: 1000 }]));
  }
  return lab;
}

/** Environment for launching the app with a fixture lab: the Node the fake interpreter runs on. */
export const LAB_TEST_ENV = { TESSERA_VOICE_LAB_TEST_RUNTIME: process.execPath };
