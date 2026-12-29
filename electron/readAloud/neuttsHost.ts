import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NEUTTS_WHEEL } from './engineFiles';
import { HelperHost } from './helperHost';
import type { HostFactory } from './ipc';
import { voiceLabProfile } from './voiceLab';

/** Parts of the package the helper uses: the engine library, the text front end's data and the built-in voices. */
const WHEEL_PARTS = ['neutts/libneutts.dylib', 'neutts/neutts-data/*', 'neutts/voices/*'];

/**
 * NeuTTS Mini 1 runs in a helper of its own (`neuttsHelper.ts`): Electron's Node with the maker's
 * engine library, which comes inside the downloaded Python package. Each start unpacks the package
 * into a fresh temporary folder, the helper's working folder, which goes when the helper stops.
 */
export function neuttsHosts(opts: { helper: string; execPath: string; log?: (line: string) => void }): Record<string, HostFactory> {
  // The build leaves the helper out when koffi's binary for Apple silicon is not installed.
  if (!existsSync(opts.helper)) return {};
  return {
    'neutts-mini': async (modelDir) => {
      const tmp = await realpath(mkdtempSync(path.join(os.tmpdir(), 'tessera-neutts-')));
      const dispose = () => rmSync(tmp, { recursive: true, force: true });
      try {
        await promisify(execFile)('/usr/bin/unzip', ['-q', path.join(modelDir, 'runtime', NEUTTS_WHEEL), ...WHEEL_PARTS, '-d', tmp]);
        const runtime = path.join(tmp, 'neutts');
        const electron = await realpath(opts.execPath);
        // Closed native code: it may read only Electron's own bundle, the helper, the model and the unpacked package.
        const readRoots = await Promise.all([path.resolve(electron, '../../..'), path.dirname(opts.helper), modelDir].map((dir) => realpath(dir)));
        const sandboxProfile = voiceLabProfile({ executables: [electron], readRoots: [...readRoots, runtime], tmp, links: [] });
        const host = new HelperHost({ engineId: 'neutts-mini', command: electron, args: [opts.helper, runtime], cwd: tmp, env: { ELECTRON_RUN_AS_NODE: '1', HOME: tmp, TMPDIR: tmp } }, { log: opts.log, sandboxProfile });
        return { host, dispose };
      } catch (err) {
        dispose();
        throw new Error(`The NeuTTS helper could not be set up: ${(err as Error).message}`);
      }
    },
  };
}
