import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelperHost, sandboxedCommand, type SynthHandle } from '../../electron/readAloud/helperHost';
import { quotesText } from '../../electron/readAloud/host';
import {
  bytesToFloats, encodeFrame, floatsToBytes, FrameDecoder, MAX_HEADER_BYTES, MAX_PAYLOAD_BYTES,
} from '../../electron/readAloud/protocol';
import { UtilityHost } from '../../electron/readAloud/utilityHost';
import type { SynthEvent, WordTiming } from '../../src/features/readAloud/engines/types';

describe('helper framing', () => {
  it('decodes a UTF-8 header and payload split at every byte boundary', () => {
    const frame = { header: { t: 'audio', id: 'café', seq: 0, sampleRate: 16000 }, payload: Uint8Array.of(1, 2, 3, 4) };
    const bytes = encodeFrame(frame);
    for (let split = 1; split < bytes.length; split++) {
      const decoder = new FrameDecoder();
      expect(decoder.push(bytes.subarray(0, split))).toEqual([]);
      expect(decoder.push(bytes.subarray(split))).toEqual([frame]);
    }
    const decoder = new FrameDecoder();
    expect(Array.from(bytes, (byte) => decoder.push(Uint8Array.of(byte))).flat()).toEqual([frame]);
  });

  it('decodes several frames in one chunk', () => {
    const frames = [{ header: { t: 'loaded' } }, { header: { t: 'done', id: '2' } }];
    expect(new FrameDecoder().push(Buffer.concat(frames.map(encodeFrame)))).toEqual(frames);
  });

  it.each([
    [MAX_HEADER_BYTES + 1, 0, 'header'],
    [1, MAX_PAYLOAD_BYTES + 1, 'payload'],
  ])('rejects an oversized frame (%s header bytes, %s payload bytes)', (headerLength, payloadLength, field) => {
    const prefix = Buffer.alloc(8);
    prefix.writeUInt32LE(headerLength);
    prefix.writeUInt32LE(payloadLength, 4);
    expect(() => new FrameDecoder().push(prefix)).toThrow(`Frame ${field} exceeds size limit`);
  });

  it.each([
    ['{', 'Invalid frame header JSON'],
    ['{"t":2}', 'Frame header requires a message type'],
    ['null', 'Frame header requires a message type'],
  ])('rejects header %s', (json, error) => {
    const prefix = Buffer.alloc(8);
    prefix.writeUInt32LE(Buffer.byteLength(json));
    expect(() => new FrameDecoder().push(Buffer.concat([prefix, Buffer.from(json)]))).toThrow(error);
  });

  it('converts little-endian Float32 samples, including an unaligned byte view', () => {
    const samples = Float32Array.of(1, -0.5, 0, 0.125);
    const bytes = floatsToBytes(samples);
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0, 0, 128, 63, 0, 0, 0, 191]);
    expect(bytesToFloats(bytes)).toEqual(samples);
    const unaligned = new Uint8Array(bytes.length + 1).subarray(1);
    unaligned.set(bytes);
    const copied = bytesToFloats(unaligned);
    unaligned.fill(0);
    expect(copied).toEqual(samples);
    expect(() => bytesToFloats(Uint8Array.of(1, 2, 3))).toThrow('multiple of four');
  });
});

async function collect(handle: SynthHandle) {
  let samples = 0;
  let firstToneSample: number | undefined;
  const words: WordTiming[] = [];
  const rates = new Set<number>();
  for await (const event of handle.events) {
    if (event.type === 'audio') {
      samples += event.samples.length;
      firstToneSample ??= event.samples[1];
      rates.add(event.sampleRate);
    } else {
      words.push(...event.words);
    }
  }
  return { samples, words, rates: [...rates], firstToneSample };
}

const fixture = fileURLToPath(new URL('../fixtures/readAloud/fake_helper.mjs', import.meta.url));
const voices = [
  { id: 'low', name: 'Low', lang: 'en-US' },
  { id: 'high', name: 'High', lang: 'en-US' },
];

describe('stdio helper', () => {
  const hosts: HelperHost[] = [];

  function helper(options: ConstructorParameters<typeof HelperHost>[1] = {}, env?: Record<string, string>) {
    const host = new HelperHost({
      engineId: 'fake', command: process.execPath, args: [fixture], env,
    }, { denyNetwork: false, ...options });
    hosts.push(host);
    return host;
  }

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.stop()));
    vi.unstubAllEnvs();
  });

  it('starts, reports voices and handles load success and failure', async () => {
    const host = helper();
    const started = host.start();
    expect(host.start()).toBe(started);
    expect(await started).toEqual({ sampleRate: 16000, voices });
    expect(host.running).toBe(true);
    await expect(host.load('/test/models', 'low')).resolves.toBeUndefined();
    await expect(host.load('/test/missing')).rejects.toThrow('Model directory is missing');
    await expect(host.load('/test/models')).resolves.toBeUndefined();
  });

  it('sends a chunk to a recognition helper with its samples and returns what was heard', async () => {
    const host = helper();
    await host.start();
    const samples = new Float32Array(1000).subarray(10, 410);
    samples[0] = 0.5;
    await expect(host.check('c1', samples, 24000)).resolves.toEqual({ text: '400 samples at 24000 Hz, first 0.5', seconds: 0.01 });
  });

  it('streams one block per word and reports character ranges and times', async () => {
    const host = helper();
    await host.start();
    const { samples, words, rates, firstToneSample } = await collect(host.synthesize('sample', 'one  two\nthree', 'low'));
    expect(samples).toBe(2400);
    expect(rates).toEqual([16000]);
    expect(firstToneSample).toBeCloseTo(Math.sin(2 * Math.PI * 220 / 16000));
    expect(words).toEqual([
      { from: 0, to: 3, start: 0, end: 0.05 },
      { from: 5, to: 8, start: 0.05, end: 0.1 },
      { from: 9, to: 14, start: 0.1, end: 0.15 },
    ]);
  });

  it('ends the iterator promptly when canceled during synthesis', async () => {
    const host = helper();
    await host.start();
    const handle = host.synthesize('cancel', 'word '.repeat(250), 'high');
    let samples = 0;
    for await (const event of handle.events) {
      if (event.type === 'audio') {
        samples += event.samples.length;
        handle.cancel();
      }
    }
    expect(samples).toBe(800);
    expect((await collect(host.synthesize('after', 'next', 'low'))).samples).toBe(800);
  });

  it('routes concurrent requests to their own iterators', async () => {
    const host = helper();
    await host.start();
    const [a, b] = await Promise.all([
      collect(host.synthesize('a', 'short', 'high')),
      collect(host.synthesize('b', 'a longer request', 'low')),
    ]);
    expect(a.samples).toBe(800);
    expect(a.words.map(({ to }) => to)).toEqual([5]);
    expect(a.firstToneSample).toBeCloseTo(Math.sin(2 * Math.PI * 440 / 16000));
    expect(b.samples).toBe(2400);
    expect(b.words.map(({ to }) => to)).toEqual([1, 8, 16]);
  });

  it('rejects only the iterator named in a synthesis error', async () => {
    const host = helper();
    await host.start();
    const failed = collect(host.synthesize('fail', 'synthesis-error', 'low'));
    const good = collect(host.synthesize('good', 'test', 'low'));
    await expect(failed).rejects.toThrow('Synthesis failed');
    await expect(good).resolves.toMatchObject({ samples: 800 });
    expect(host.running).toBe(true);
  });

  it('rejects every pending iterator when the helper crashes', async () => {
    const host = helper();
    await host.start();
    const failed = [
      collect(host.synthesize('crash', 'crash', 'low')),
      collect(host.synthesize('also-pending', 'another request', 'low')),
    ];
    await Promise.all(failed.map((pending) => expect(pending).rejects.toThrow(/helper fake exited with code 3|helper fake: stdout closed/)));
    expect(host.running).toBe(false);
  });

  it('kills the helper and rejects synthesis on a malformed frame', async () => {
    const host = helper();
    await host.start();
    await expect(collect(host.synthesize('bad-frame', 'malformed', 'low'))).rejects.toThrow('Invalid helper frame');
    expect(host.running).toBe(false);
  });

  it('stops idempotently and can start again', async () => {
    const host = helper();
    await host.start();
    const stopped = host.stop();
    expect(host.stop()).toBe(stopped);
    await stopped;
    expect(host.running).toBe(false);
    await host.stop();
    await expect(host.start()).resolves.toMatchObject({ sampleRate: 16000 });
  });

  it('passes only the minimal parent environment and filters proxies from overrides', async () => {
    vi.stubEnv('HTTP_PROXY', 'http://localhost');
    vi.stubEnv('READ_ALOUD_TEST_PARENT_ONLY', 'hidden');
    const logs: string[] = [];
    const host = helper({ log: (line) => logs.push(line) }, {
      HTTPS_PROXY: 'http://localhost', all_proxy: 'http://localhost', NO_PROXY: '*', FIXTURE_ENV: 'visible',
    });
    await host.start();
    await collect(host.synthesize('env', 'env', 'low'));
    const keys = JSON.parse(logs[0]) as string[];
    expect(keys).toContain('FIXTURE_ENV');
    const allowed = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'FIXTURE_ENV'];
    // macOS injects this key when spawning a process.
    if (process.platform === 'darwin') allowed.push('__CF_USER_TEXT_ENCODING');
    expect(keys.filter((key) => !allowed.includes(key))).toEqual([]);
  });

  it('keeps note text a helper prints to stderr out of the log', async () => {
    const logs: string[] = [];
    const host = helper({ log: (line) => logs.push(line) });
    await host.start();
    await collect(host.synthesize('echo', 'echo-stderr Northlight quarterly revenue fell in Lisbon', 'low'));
    await vi.waitFor(() => expect(logs.length).toBeGreaterThan(0));
    expect(logs.join('\n')).not.toMatch(/quarterly|Lisbon/);
    await host.stop();
  });

  it('withholds a helper line that quotes a one or two word text', () => {
    expect(quotesText('Processing text: Lisbon', 'Lisbon')).toBe(true);
    expect(quotesText('Processing text: new york.', 'New York')).toBe(true);
    expect(quotesText('ValueError: bad input "Fjord tours"', 'Fjord tours!')).toBe(true);
    // A short word matches too much log text to be worth hiding.
    expect(quotesText('loaded env in 2 s', 'env')).toBe(false);
    expect(quotesText('loading York data', 'New York')).toBe(false);
  });

  it('refuses to start a helper it cannot sandbox', () => {
    expect(() => sandboxedCommand('node', ['helper.js'], 'linux')).toThrow('Read aloud helpers need the macOS sandbox');
    expect(() => sandboxedCommand('node', ['helper.js'], 'darwin', undefined, () => false)).toThrow('Read aloud helpers need the macOS sandbox');
    expect(sandboxedCommand('node', ['helper.js'], 'darwin', '(version 1)', () => true)).toEqual({
      command: '/usr/bin/sandbox-exec', args: ['-p', '(version 1)', 'node', 'helper.js'],
    });
  });

  it.skipIf(process.platform !== 'darwin').each([
    [true, /^network:denied \S+/],
    [false, /^network:ok$/],
  ])('probes loopback with network denial set to %s', async (denyNetwork, result) => {
    const logs: string[] = [];
    const host = helper({ denyNetwork, log: (line) => logs.push(line) });
    try {
      await host.start();
    } catch (err) {
      throw new Error(`Helper startup failed with denyNetwork=${denyNetwork}: ${logs.join('\n')}`, { cause: err });
    }
    await collect(host.synthesize('probe', 'probe-network', 'low'));
    expect(logs).toEqual([expect.stringMatching(result)]);
  });
});

class FakeChannel extends EventEmitter {
  readonly messages: Record<string, unknown>[] = [];
  killed = false;

  constructor(ready = true, version = 1) {
    super();
    if (ready) queueMicrotask(() => this.reply({ t: 'ready', protocol: version, engine: 'fake', sampleRate: 16000, voices }));
  }

  reply(message: Record<string, unknown>) {
    this.emit('message', message);
  }

  postMessage(message: unknown) {
    const frame = message as Record<string, unknown>;
    this.messages.push(frame);
    if (frame.t === 'load') {
      if (String(frame.modelDir).includes('missing')) this.reply({ t: 'error', message: 'Model directory is missing' });
      else this.reply({ t: 'loaded' });
    } else if (frame.t === 'cancel') {
      this.reply({ t: 'done', id: frame.id });
    } else if (frame.t === 'shutdown') {
      this.emit('exit', 0);
    }
  }

  kill() {
    this.killed = true;
    this.emit('exit', 1);
  }
}

describe('utility helper', () => {
  it('starts, loads and routes interleaved typed audio and word timings by id', async () => {
    const channel = new FakeChannel();
    const host = new UtilityHost(() => channel, { engineId: 'fake' });
    try {
      expect(await host.start()).toEqual({ sampleRate: 16000, voices });
      await host.load('/test/models');
      await expect(host.load('/test/missing')).rejects.toThrow('Model directory is missing');
      const a = collect(host.synthesize('a', 'one', 'low', { after: 'two' }));
      const b = collect(host.synthesize('b', 'two', 'high'));
      expect(channel.messages).toContainEqual({ t: 'synth', id: 'a', text: 'one', voice: 'low', context: { after: 'two' } });
      channel.reply({ t: 'audio', id: 'b', seq: 0, sampleRate: 16000, samples: new Float32Array(800) });
      const words = [{ from: 0, to: 3, start: 0, end: 0.05 }];
      channel.reply({ t: 'words', id: 'a', words });
      channel.reply({ t: 'done', id: 'a' });
      channel.reply({ t: 'done', id: 'b' });
      await expect(a).resolves.toMatchObject({ words, samples: 0 });
      await expect(b).resolves.toMatchObject({ samples: 800, rates: [16000] });
    } finally {
      await host.stop();
      await host.stop();
    }
    expect(host.running).toBe(false);
    expect(channel.killed).toBe(false);
  });

  it('sends cancel and ends a waiting iterator, then rejects pending work on exit', async () => {
    const channel = new FakeChannel();
    const host = new UtilityHost(() => channel);
    await host.start();
    const handle = host.synthesize('cancel', 'test', 'low');
    const iterator: AsyncIterator<SynthEvent> = handle.events[Symbol.asyncIterator]();
    const pending = iterator.next();
    handle.cancel();
    expect(channel.messages).toContainEqual({ t: 'cancel', id: 'cancel' });
    await expect(pending).resolves.toMatchObject({ done: true });
    const onExit = collect(host.synthesize('exit', 'test', 'low'));
    channel.emit('exit', 3);
    await expect(onExit).rejects.toThrow('utility process exited with code 3');
    expect(host.running).toBe(false);
  });

  it('rejects an incompatible protocol version and kills the utility process', async () => {
    const channel = new FakeChannel(true, 2);
    const host = new UtilityHost(() => channel);
    await expect(host.start()).rejects.toThrow('Incompatible read aloud helper protocol version');
    expect(channel.killed).toBe(true);
    expect(host.running).toBe(false);
  });

  it('kills a utility process that misses the ready deadline', async () => {
    const channel = new FakeChannel(false);
    const host = new UtilityHost(() => channel, { startTimeoutMs: 10 });
    await expect(host.start()).rejects.toThrow('Timed out');
    expect(channel.killed).toBe(true);
    expect(host.running).toBe(false);
  });
});
