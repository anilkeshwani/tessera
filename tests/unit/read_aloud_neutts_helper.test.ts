import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SynthHandle } from '../../electron/readAloud/host';
import type { HostFactory } from '../../electron/readAloud/ipc';
import { neuttsHosts } from '../../electron/readAloud/neuttsHost';
import type { WordTiming } from '../../src/features/readAloud/engines/types';

/**
 * Runs the real NeuTTS helper under its sandbox. It needs the built helper
 * (`node scripts/build_electron_main.mjs`) and TESSERA_NEUTTS_MODELS naming an engine folder as the
 * app downloads it. Without them the suite is skipped.
 */
const helper = fileURLToPath(new URL('../../dist-electron/neutts/neuttsHelper.cjs', import.meta.url));
const models = process.env.TESSERA_NEUTTS_MODELS;
// The app runs the helper with Electron's Node, which differs from plain Node (no external buffers), so the test does too.
const electron = createRequire(import.meta.url)('electron') as unknown as string;

async function collect(handle: SynthHandle) {
  let samples = 0;
  const words: WordTiming[] = [];
  for await (const ev of handle.events) {
    if (ev.type === 'audio') {
      expect(ev.sampleRate).toBe(24000);
      samples += ev.samples.length;
    } else words.push(...ev.words);
  }
  return { seconds: samples / 24000, words };
}

describe('neuttsHosts', () => {
  it('offers the engine only where the build made its helper', () => {
    expect(neuttsHosts({ helper: '/nonexistent/neuttsHelper.cjs', execPath: process.execPath })).toEqual({});
    expect(Object.keys(neuttsHosts({ helper: fileURLToPath(import.meta.url), execPath: process.execPath }))).toEqual(['neutts-mini']);
  });
});

describe.skipIf(!models || !existsSync(helper))('NeuTTS helper with the real library', () => {
  let made: Awaited<ReturnType<HostFactory>>;

  beforeAll(async () => {
    made = await neuttsHosts({ helper, execPath: electron })['neutts-mini'](models!);
    expect(await made.host.start()).toEqual({ sampleRate: 24000, voices: [] });
    await made.host.load(models!, 'arthur');
  }, 120_000);

  afterAll(async () => {
    await made?.host.stop();
    made?.dispose?.();
  });

  it('speaks a sentence and times each word against the text as written', async () => {
    const text = 'It costs $5 on 3 May, said Zo\u00eb.';
    const { seconds, words } = await collect(made.host.synthesize('s1', text, 'arthur'));
    expect(seconds).toBeGreaterThan(1);
    expect(seconds).toBeLessThan(12);
    expect(words.length).toBeGreaterThanOrEqual(8);
    expect(text.slice(words[0].from, words[0].to)).toBe('It');
    // "$5" is spoken as two words that share one place in the text.
    expect(words.filter((w) => text.slice(w.from, w.to) === '$5').length).toBe(2);
    expect(text.slice(words.at(-1)!.from, words.at(-1)!.to)).toMatch(/^Zo\u00eb/);
    for (const [i, w] of words.entries()) {
      expect(w.end).toBeGreaterThanOrEqual(w.start);
      if (i) expect(w.start).toBeGreaterThanOrEqual(words[i - 1].start);
    }
    expect(words.at(-1)!.end).toBeLessThanOrEqual(seconds + 0.1);
  }, 60_000);

  it('speaks another language with a voice of that language', async () => {
    const { seconds } = await collect(made.host.synthesize('s2', 'Der Zug kommt um 9 Uhr an.', 'lena'));
    expect(seconds).toBeGreaterThan(1);
  }, 60_000);

  it('stops a request that is cancelled and goes on with the next', async () => {
    const long = made.host.synthesize('s3', 'The first part of this sentence is long enough to be cut off, because it goes on and on about nothing at all for quite some time.', 'arthur');
    let heard = 0;
    let samples = 0;
    for await (const ev of long.events) {
      if (ev.type !== 'audio') continue;
      samples += ev.samples.length;
      if (++heard === 1) long.cancel();
    }
    // The whole sentence runs about 8 s; a cancel the library ignored would deliver all of it.
    expect(samples / 24000).toBeLessThan(4);
    const { seconds } = await collect(made.host.synthesize('s4', 'Short and done.', 'arthur'));
    expect(seconds).toBeGreaterThan(0.5);
  }, 60_000);

  it('reports an unknown voice, passes over text the model refuses, and keeps running', async () => {
    await expect(collect(made.host.synthesize('s5', 'Hello.', 'nobody'))).rejects.toThrow('Unknown voice: nobody');
    expect((await collect(made.host.synthesize('s6', 'word '.repeat(3000), 'arthur'))).seconds).toBe(0);
    expect((await collect(made.host.synthesize('s7', 'Still here.', 'arthur'))).seconds).toBeGreaterThan(0.3);
  }, 60_000);

  it('exits at once when stopped mid-sentence and leaves no temporary folder', async () => {
    const folders = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith('tessera-neutts-'));
    const before = folders().length;
    const speaking = made.host.synthesize('s8', 'This sentence is still being spoken when the helper is told to stop, so the library is busy.', 'arthur');
    await speaking.events[Symbol.asyncIterator]().next();
    const t0 = Date.now();
    await made.host.stop();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(folders().length).toBe(before - 1);
  }, 60_000);
});
