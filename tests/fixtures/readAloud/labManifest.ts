/** One valid `engines.json` engine for tests, with fields replaced by `over`. */
export function manifestEngine(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'kitten-mini',
    name: 'Kitten TTS Mini 0.8',
    maker: 'KittenML',
    description: 'Small ONNX model.',
    runtime: 'ONNX Runtime',
    languages: ['en-US'],
    voices: [{ id: 'expr-voice-2-f', name: 'Voice 2', lang: 'en-US' }],
    sampleRate: 24000,
    license: { id: 'Apache-2.0', summary: 'Apache-2.0.', url: 'https://huggingface.co/KittenML/kitten-tts-mini-0.8' },
    launch: { env: 'light', script: 'helper/serve.py', args: ['--engine', 'kitten-mini'] },
    models: ['kitten-tts-mini-0.8'],
    measured: { realTimeFactor: 40, loadedRealTimeFactor: 22, memoryMb: 310, firstAudioMs: 90, measuredOn: 'Apple M5, 2026-12-10' },
    ...over,
  };
}
