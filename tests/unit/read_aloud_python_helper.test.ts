import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeFrame, FrameDecoder, type Frame } from '../../electron/readAloud/protocol';

/**
 * The voice lab helper (`tessera_voice_helper.py`) run with a stand-in engine module, so the test
 * needs only a system Python: the stand-in raises errors that quote their input, as some TTS front
 * ends do, and the helper must not pass that text on to the app.
 */

const HELPER = fileURLToPath(new URL('../../electron/readAloud/voiceLab/tessera_voice_helper.py', import.meta.url));
const python = ['python3', '/usr/bin/python3'].find((p) => spawnSync(p, ['-c', 'import sys; assert sys.version_info >= (3, 9)']).status === 0);

const STUB = `
import sys, types, runpy
class Quoting:
    sample_rate = 16000
    default_voice = "v"
    def __init__(self, model_dir):
        self.model = None
    def voices(self):
        return ["v"]
    def load(self):
        self.model = object()
    def synth(self, text, voice, attempt=0):
        if text == "Ready.":
            return
        raise ValueError(f"could not phonemize {text!r}, stuck at {' '.join(text.split()[-3:])}")
        yield
stub = types.ModuleType("voice_lab_engines")
stub.ENGINES = {"quoting": Quoting}
stub.CHECKERS = {}
sys.modules["voice_lab_engines"] = stub
sys.argv = [sys.argv[1], "--engine", "quoting", "--model-dir", sys.argv[2]]
runpy.run_path(sys.argv[0], run_name="__main__")
`;

async function exchange(commands: Frame['header'][], until: (f: Frame) => boolean): Promise<Frame[]> {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const child = spawn(python!, ['-c', STUB, HELPER, dir], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  const decoder = new FrameDecoder();
  const frames: Frame[] = [];
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`helper did not answer; stderr: ${stderr}`)), 10_000);
      child.on('exit', () => reject(new Error(`helper exited; stderr: ${stderr}`)));
      child.stdout.on('data', (d: Buffer) => {
        for (const f of decoder.push(new Uint8Array(d))) {
          frames.push(f);
          if (f.header.t === 'ready') for (const c of commands) child.stdin.write(encodeFrame({ header: c }));
          if (until(f)) {
            clearTimeout(timer);
            resolve();
          }
        }
      });
    });
  } finally {
    child.kill();
  }
  return frames;
}

describe.skipIf(!python)('the Python voice lab helper', () => {
  it('replaces the text being read in an engine error', async () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    const text = 'Northlight quarterly revenue fell in Lisbon';
    const frames = await exchange(
      [
        { t: 'load', modelDir: dir },
        { t: 'synth', id: 's1', text, voice: 'v', context: { before: 'Earlier the Oslo office', after: 'Later in Porto' } },
      ],
      (f) => f.header.t === 'error' && f.header.id === 's1',
    );
    const error = frames.find((f) => f.header.t === 'error' && f.header.id === 's1')!.header;
    // The whole text is replaced; a fragment of three words or more withholds the detail.
    expect(error).toMatchObject({ id: 's1', message: expect.stringMatching(/^ValueError: /) });
    expect(error.message).not.toMatch(/Northlight|quarterly|Lisbon/);
  });
});
