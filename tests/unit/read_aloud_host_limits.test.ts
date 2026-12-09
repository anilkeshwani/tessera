import { describe, expect, it } from 'vitest';
import { ReadAloudHost, type HostOptions, type TransportEvents } from '../../electron/readAloud/host';
import { PROTOCOL_VERSION } from '../../electron/readAloud/protocol';

/** A helper driven by the test: `reply` stands for what the helper writes, `sent` for what it reads. */
class ScriptedHost extends ReadAloudHost {
  events!: TransportEvents;
  sent: Record<string, unknown>[] = [];
  killed = false;

  constructor(opts: HostOptions = {}) {
    super(opts, 'fake');
  }

  protected connect(events: TransportEvents) {
    this.events = events;
    return {
      send: (header: Record<string, unknown>) => { this.sent.push(header); },
      kill: () => { this.killed = true; },
    };
  }

  reply(header: Record<string, unknown>, samples?: Float32Array) {
    this.events.message(header, samples);
  }

  ready(sampleRate = 24000) {
    this.reply({ t: 'ready', protocol: PROTOCOL_VERSION, engine: 'fake', sampleRate, voices: [] });
  }
}

describe('helper sample rates', () => {
  it.each([1, 2999, 768_001, 1e9])('refuses a helper that announces %s Hz', async (rate) => {
    const host = new ScriptedHost();
    const started = host.start();
    host.ready(rate);
    await expect(started).rejects.toThrow('Invalid read aloud ready message');
    expect(host.killed).toBe(true);
  });

  it.each([3000, 768_000])('accepts %s Hz', async (rate) => {
    const host = new ScriptedHost();
    const started = host.start();
    host.ready(rate);
    await expect(started).resolves.toMatchObject({ sampleRate: rate });
  });

  it('fails a synthesis whose audio block names an absurd rate', async () => {
    const host = new ScriptedHost();
    const started = host.start();
    host.ready();
    await started;
    const handle = host.synthesize('a', 'Words', 'v');
    host.reply({ t: 'audio', id: 'a', seq: 0, sampleRate: 50_000_000 }, new Float32Array(10));
    host.reply({ t: 'done', id: 'a' });
    await expect((async () => {
      for await (const _ of handle.events) void _;
    })()).rejects.toThrow('Invalid read aloud audio message');
  });
});

describe('helper deadlines', () => {
  it('kills a helper whose model load never answers', async () => {
    const host = new ScriptedHost({ loadTimeoutMs: 30 });
    const started = host.start();
    host.ready();
    await started;
    await expect(host.load('/models/x')).rejects.toThrow('Timed out loading the voice model');
    expect(host.killed).toBe(true);
    expect(host.running).toBe(false);
  });

  it('kills a recognition helper whose check never answers', async () => {
    const host = new ScriptedHost({ checkTimeoutMs: 30 });
    const started = host.start();
    host.ready();
    await started;
    await expect(host.check('c1', new Float32Array(16), 16000)).rejects.toThrow('Timed out waiting for the recognition check');
    expect(host.killed).toBe(true);
  });

  it('keeps a helper that answers in time', async () => {
    const host = new ScriptedHost({ loadTimeoutMs: 30, checkTimeoutMs: 30 });
    const started = host.start();
    host.ready();
    await started;
    const loading = host.load('/models/x');
    await Promise.resolve();
    await Promise.resolve();
    host.reply({ t: 'loaded' });
    await loading;
    const checking = host.check('c1', new Float32Array(16), 16000);
    host.reply({ t: 'checked', id: 'c1', text: 'hello', seconds: 0.1 });
    await expect(checking).resolves.toEqual({ text: 'hello', seconds: 0.1 });
    await new Promise((r) => setTimeout(r, 60));
    expect(host.killed).toBe(false);
  });
});
