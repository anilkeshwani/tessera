import { describe, expect, it } from 'vitest';
import { MAX_MANIFEST_BYTES, parseLabManifest } from '../../electron/readAloud/labManifest';
import { manifestEngine } from '../fixtures/readAloud/labManifest';

const parse = (engines: unknown[], reserved = ['system', 'lab-phonon']) => parseLabManifest(JSON.stringify({ schema: 1, engines }), new Set(reserved));

describe('lab manifests', () => {
  it('reads a valid engine as a lab helper engine with its budget and license', () => {
    const r = parse([manifestEngine()]);
    expect(r.problems).toEqual([]);
    expect(r.engines).toHaveLength(1);
    const e = r.engines[0];
    expect(e.info).toMatchObject({ id: 'kitten-mini', runtime: 'helper', output: 'pcm', voiceLab: true, latinOnly: true, runtimeName: 'ONNX Runtime', sampleRate: 24000 });
    expect(e.info.budget).toEqual({ realTimeFactor: 40, loadedRealTimeFactor: 22, memoryMb: 310, firstAudioMs: 90, measuredOn: 'Apple M5, 2026-12-10' });
    expect(e.launch).toEqual({ env: 'light', script: 'helper/serve.py', args: ['--engine', 'kitten-mini'] });
    expect(e.models).toEqual(['kitten-tts-mini-0.8']);
  });

  it('accepts a native helper program in place of a Python script', () => {
    const r = parse([manifestEngine({ launch: { command: 'helper/bin/kokoro-coreml' } })]);
    expect(r.problems).toEqual([]);
    expect(r.engines[0].launch).toEqual({ command: 'helper/bin/kokoro-coreml', args: [] });
  });

  it.each([
    ['an id the app already uses', { id: 'lab-phonon' }, /already taken/],
    ['an id with capitals', { id: 'Kitten' }, /id is not valid/],
    ['markup in the name', { name: '<img src=x onerror=alert(1)>' }, /plain text/],
    ['a control character in the description', { description: 'a\u0007b' }, /plain text/],
    ['a long description', { description: 'x'.repeat(301) }, /1 to 300/],
    ['a script outside the lab', { launch: { env: 'light', script: '../../evil.py' } }, /script is not valid/],
    ['a script that climbs out of a folder', { launch: { env: 'light', script: 'helper/../../evil.py' } }, /inside the lab/],
    ['an absolute script path', { launch: { env: 'light', script: '/usr/bin/python3' } }, /not valid/],
    ['an absolute command', { launch: { command: '/bin/sh' } }, /not valid/],
    ['both a command and a script', { launch: { command: 'helper/x', env: 'light', script: 'helper/y.py' } }, /either command/],
    ['an env name with a slash', { launch: { env: '../env', script: 'helper/x.py' } }, /env is not valid/],
    ['an argument that sets the model folder', { launch: { env: 'light', script: 'h.py', args: ['--model-dir', '/'] } }, /may not set --model-dir/],
    ['a model folder outside models/', { models: ['../../Documents'] }, /models\[0\] is not valid/],
    ['a hidden model folder', { models: ['.ssh'] }, /dot/],
    ['a sandbox allowance the app does not grant', { sandbox: ['network'] }, /not an allowance/],
    ['a plain http license address', { license: { id: 'MIT', summary: 'MIT.', url: 'http://example.com' } }, /https/],
    ['a javascript license address', { license: { id: 'MIT', summary: 'MIT.', url: 'javascript:alert(1)' } }, /https/],
    ['an unknown field', { onload: 'x' }, /unknown field/],
    ['a sample rate out of range', { sampleRate: 1e9 }, /sampleRate/],
    ['a fractional sample rate', { sampleRate: 22050.5 }, /whole number/],
    ['no voices', { voices: [] }, /voices must list/],
    ['a negative memory figure', { measured: { realTimeFactor: 1, loadedRealTimeFactor: 1, memoryMb: -1, firstAudioMs: 1, measuredOn: 'x' } }, /memoryMb/],
  ])('refuses %s', (_what, over, problem) => {
    const r = parse([manifestEngine(over)]);
    expect(r.engines).toEqual([]);
    expect(r.problems).toEqual([expect.stringMatching(problem)]);
  });

  it('keeps the valid engines when one is refused, and refuses a repeated id', () => {
    const r = parse([manifestEngine(), manifestEngine({ name: 'Again' }), manifestEngine({ id: 'supertonic-3', name: 'Supertonic 3' }), manifestEngine({ id: 7 })]);
    expect(r.engines.map((e) => e.info.id)).toEqual(['kitten-mini', 'supertonic-3']);
    expect(r.problems).toEqual([expect.stringMatching(/already taken/), expect.stringMatching(/id is not valid/)]);
  });

  it('refuses a file that is not a schema 1 manifest', () => {
    expect(parseLabManifest('{', new Set()).problems).toEqual(['engines.json is not valid JSON']);
    expect(parseLabManifest(JSON.stringify({ schema: 2, engines: [] }), new Set()).problems).toEqual(['engines.json: schema must be 1']);
    expect(parseLabManifest(JSON.stringify({ schema: 1, engines: [], x: 1 }), new Set()).problems[0]).toMatch(/unknown field/);
    expect(parseLabManifest(' '.repeat(MAX_MANIFEST_BYTES + 1), new Set()).problems[0]).toMatch(/larger than/);
    expect(parseLabManifest(JSON.stringify({ schema: 1, engines: Array(33).fill(manifestEngine()) }), new Set()).problems[0]).toMatch(/1 to 32/);
  });
});
