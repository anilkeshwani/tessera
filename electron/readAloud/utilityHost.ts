import { ReadAloudHost, type HostOptions, type TransportEvents } from './host';
import type { Frame } from './protocol';

export interface MessageChannelLike {
  postMessage(msg: unknown, transfer?: unknown[]): void;
  on(event: 'message', cb: (msg: unknown) => void): void;
  on(event: 'exit', cb: (code: number) => void): void;
  kill(): void;
}

export class UtilityHost extends ReadAloudHost {
  constructor(private readonly spawn: () => MessageChannelLike, opts: HostOptions & { engineId?: string } = {}) {
    super(opts, opts.engineId);
  }

  protected connect(events: TransportEvents) {
    const channel = this.spawn();
    channel.on('exit', (code) => events.exit(new Error(`Read aloud utility process exited with code ${code}`)));
    channel.on('message', (msg) => {
      const samples = (msg as { samples?: Float32Array } | null)?.samples;
      events.message(msg, samples);
    });
    return {
      send: (header: Frame['header']) => channel.postMessage(header),
      kill: () => channel.kill(),
    };
  }
}
