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
