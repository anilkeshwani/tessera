import { EventEmitter } from 'node:events';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { ReadAloudHost, type TransportEvents } from '../../electron/readAloud/host';
import { registerReadAloudIpc, type HostFactory } from '../../electron/readAloud/ipc';
import { PROTOCOL_VERSION } from '../../electron/readAloud/protocol';

/** A helper that takes `loadMs` to load and, like the real one, exits with code 0 on shutdown. */
class FakeHost extends ReadAloudHost {
  static alive = new Set<FakeHost>();
  static peak = 0;
  static spawned: string[] = [];

  constructor(private readonly id: string, private readonly loadMs: number) {
    super({}, id);
  }

  protected connect(events: TransportEvents) {
    FakeHost.alive.add(this);
    FakeHost.spawned.push(this.id);
    FakeHost.peak = Math.max(FakeHost.peak, FakeHost.alive.size);
    let gone = false;
    const exit = (why: string) => {
      if (gone) return;
      gone = true;
      FakeHost.alive.delete(this);
      setTimeout(() => events.exit(new Error(`Read aloud helper ${this.id} exited with ${why}`)), 1);
    };
    setTimeout(() => !gone && events.message({ t: 'ready', protocol: PROTOCOL_VERSION, engine: this.id, sampleRate: 24000, voices: [] }), 1);
    return {
      send: (header: Record<string, unknown>) => {
        if (header.t === 'load') setTimeout(() => !gone && events.message({ t: 'loaded' }), this.loadMs);
        if (header.t === 'shutdown') exit('code 0');
      },
      kill: () => exit('SIGKILL'),
    };
  }
}

function setup(loadMs: Record<string, number>) {
  FakeHost.alive.clear();
  FakeHost.peak = 0;
  FakeHost.spawned = [];
  const hosts: Record<string, HostFactory> = {};
  for (const [id, ms] of Object.entries(loadMs)) hosts[id] = () => ({ host: new FakeHost(id, ms) });
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const sender = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false, send: vi.fn() }) as unknown as WebContents & EventEmitter;
  const event = { sender } as IpcMainInvokeEvent;
  const ipc = registerReadAloudIpc({
    handle<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) {
      handlers.set(channel, (e, ...args) => fn(e, ...(args as A)));
    },
    on: vi.fn(),
    userData: '/nonexistent-user-data',
    hosts,
  });
  const call = (name: string, ...args: unknown[]) => Promise.resolve(handlers.get(`read-aloud:${name}`)!(event, ...args));
  return { ipc, call, sender };
}

const settle = (p: Promise<unknown>) => p.then((value) => ({ ok: true as const, value }), (error: Error) => ({ ok: false as const, error }));

describe('read aloud engine switching in the main process', () => {
  it('ends superseded loads quietly across three engines and keeps one helper', async () => {
    const { ipc, call } = setup({ 'lab-ming': 80, 'lab-breeze': 40, 'lab-phonon': 20 });
    const ming = settle(call('load', 'lab-ming'));
    await new Promise((r) => setTimeout(r, 10));
    const breeze = settle(call('load', 'lab-breeze'));
    await new Promise((r) => setTimeout(r, 5));
    const phonon = settle(call('load', 'lab-phonon'));
    const results = await Promise.all([ming, breeze, phonon]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(results[0]).toMatchObject({ value: { superseded: true } });
    expect(results[1]).toMatchObject({ value: { superseded: true } });
    expect(results[2]).toMatchObject({ value: { sampleRate: 24000 } });
    expect(results[2].ok && (results[2].value as { superseded?: boolean }).superseded).toBeFalsy();
    expect(FakeHost.peak).toBe(1);
    expect([...FakeHost.alive].length).toBe(1);
    await ipc.dispose();
    expect(FakeHost.alive.size).toBe(0);
  });

  it('never holds two helpers when loads arrive back to back, and can switch back to the first', async () => {
    const { ipc, call } = setup({ 'lab-ming': 60, 'lab-breeze': 30, 'lab-phonon': 10 });
    const a = settle(call('load', 'lab-ming'));
    const b = settle(call('load', 'lab-breeze'));
    const c = settle(call('load', 'lab-phonon'));
    const back = settle(call('load', 'lab-ming'));
    const results = await Promise.all([a, b, c, back]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results[3]).toMatchObject({ value: { sampleRate: 24000 } });
    expect((results[3] as { value: { superseded?: boolean } }).value.superseded).toBeFalsy();
    expect(FakeHost.peak).toBe(1);
    expect(FakeHost.alive.size).toBe(1);
    // Engines superseded before they started never spawn a helper.
    expect(FakeHost.spawned.filter((id) => id !== 'lab-ming')).toEqual([]);
    await ipc.dispose();
  });

  it('switches back to an engine that was still loading', async () => {
    const { ipc, call } = setup({ 'lab-ming': 50, 'lab-breeze': 50 });
    const a = settle(call('load', 'lab-ming'));
    await new Promise((r) => setTimeout(r, 10));
    const b = settle(call('load', 'lab-breeze'));
    await new Promise((r) => setTimeout(r, 10));
    const back = settle(call('load', 'lab-ming'));
    const results = await Promise.all([a, b, back]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results[2]).toMatchObject({ value: { sampleRate: 24000 } });
    expect(FakeHost.peak).toBe(1);
    expect(FakeHost.alive.size).toBe(1);
    await ipc.dispose();
  });

  it('unloads only the engine it names', async () => {
    const { ipc, call } = setup({ 'lab-ming': 5, 'lab-breeze': 40 });
    await call('load', 'lab-ming');
    const breeze = settle(call('load', 'lab-breeze'));
    // A stale release of the old engine must not stop the one now loading.
    await call('unload', 'lab-ming');
    expect(await breeze).toMatchObject({ ok: true, value: { sampleRate: 24000 } });
    expect(FakeHost.alive.size).toBe(1);
    await call('unload', 'lab-breeze');
    expect(FakeHost.alive.size).toBe(0);
    await ipc.dispose();
  });

  it('keeps one destroyed listener per window however often engines switch', async () => {
    const { ipc, call, sender } = setup({ 'lab-ming': 1, 'lab-breeze': 1, 'lab-phonon': 1 });
    const ids = ['lab-ming', 'lab-breeze', 'lab-phonon'];
    await call('load', ids[0]);
    const after1 = sender.listenerCount('destroyed');
    for (let i = 1; i <= 15; i++) await call('load', ids[i % 3]);
    expect(sender.listenerCount('destroyed')).toBe(after1);
    expect(after1).toBeLessThanOrEqual(1);
    // Closing the window still releases the engine.
    sender.emit('destroyed');
    await vi.waitFor(() => expect(FakeHost.alive.size).toBe(0));
    await ipc.dispose();
  });
});
