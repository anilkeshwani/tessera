import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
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

/** One engine of the fixture `engines.json`; `over` replaces fields. */
function fixtureEngine(id: string, name: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, name, maker: 'Fixture', description: 'A fixture engine.', runtime: 'Fake', languages: ['en-US'],
    voices: [{ id: 'low', name: 'Low', lang: 'en-US' }], sampleRate: 16000,
    license: { id: 'Apache-2.0', summary: 'Apache-2.0.' },
    launch: { env: 'light', script: 'helper/serve.py', args: ['--engine', id] },
    models: ['fx-model'],
    ...over,
  };
}

/**
 * A second lab folder that describes its engines in `engines.json`: a steady one with a license that
 * needs a note, one measured near real time and one the app refuses. Its "Python" is the fake helper
 * of `fixtureLab`, which must be made first under the same `folder`.
 */
export function fixtureManifestLab(folder: string): string {
  const root = realpathSync(folder);
  const interpreter = join(root, 'cpython', 'bin', 'python3.13');
  if (!existsSync(interpreter)) throw new Error('fixtureLab comes first');
  const lab = join(root, 'lab-light');
  mkdirSync(join(lab, 'helper'), { recursive: true });
  writeFileSync(join(lab, 'helper', 'serve.py'), '');
  mkdirSync(join(lab, 'env', 'light', 'bin'), { recursive: true });
  writeFileSync(join(lab, 'env', 'light', 'pyvenv.cfg'), `home = ${join(root, 'cpython', 'bin')}\n`);
  symlinkSync(interpreter, join(lab, 'env', 'light', 'bin', 'python'));
  mkdirSync(join(lab, 'models', 'fx-model'), { recursive: true });
  writeFileSync(join(lab, 'models', 'fx-model', 'weights.bin'), 'x'.repeat(500));
  writeFileSync(join(lab, 'models', 'fx-model.manifest.json'), JSON.stringify([{ file: 'weights.bin', size: 500 }]));
  const on = 'Fixture Mac, busy';
  writeFileSync(join(lab, 'engines.json'), JSON.stringify({
    schema: 1,
    engines: [
      fixtureEngine('fx-light', 'Fixture Light', {
        license: { id: 'OpenRAIL-M', summary: 'Weights OpenRAIL-M: published output must be labeled as machine generated.' },
        trialOnly: true,
        measured: { realTimeFactor: 40, loadedRealTimeFactor: 22, memoryMb: 310, firstAudioMs: 90, measuredOn: on },
      }),
      fixtureEngine('fx-heavy', 'Fixture Heavy', { measured: { realTimeFactor: 1.2, loadedRealTimeFactor: 1.1, memoryMb: 3000, firstAudioMs: 900, measuredOn: on } }),
      fixtureEngine('fx-refused', 'Fixture Refused', { shell: 'rm -rf' }),
    ],
  }));
  return lab;
}

/** Environment for launching the app with a fixture lab: the Node the fake interpreter runs on. */
export const LAB_TEST_ENV = { TESSERA_VOICE_LAB_TEST_RUNTIME: process.execPath };
