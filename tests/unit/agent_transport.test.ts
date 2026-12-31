import { describe, expect, it, vi } from 'vitest';
import { createCheckpoints, createElectronTransport } from '@/features/agent/transport';
import type { AgentProcessEvent, AgentStartOptions, NativeAgent } from '@/platform/agentNative';

const OPTS = { vaultId: 'v', exclude: [], allowShell: false, allowWeb: true, sandboxShell: true, systemPrompt: '' } satisfies AgentStartOptions;

function fakeNative() {
  const listeners = new Set<(ev: AgentProcessEvent) => void>();
  const native = {
    probe: vi.fn(),
    start: vi.fn(async (_id: number, _opts: AgentStartOptions) => {}),
    write: vi.fn(),
    stop: vi.fn(),
    onEvent: vi.fn((cb: (ev: AgentProcessEvent) => void) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    }),
    checkpoint: { snapshot: vi.fn(async () => 'c1'), changes: vi.fn(async () => []), read: vi.fn(async () => null), restore: vi.fn(async () => ['a.md']) },
  };
  const emit = (ev: AgentProcessEvent) => [...listeners].forEach((cb) => cb(ev));
  return { native: native as typeof native & NativeAgent, emit, listeners, id: (n = -1) => native.start.mock.calls.at(n)![0] };
}

describe('agent transport', () => {
  it('parses its own lines and drops everything else', async () => {
    const f = fakeNative();
    const t = createElectronTransport(f.native);
    const seen: unknown[] = [];
    t.onMessage((m) => seen.push(m));
    await t.start(OPTS);
    f.emit({ type: 'lines', id: f.id(), lines: ['{"type":"a","x":1}', 'warning', '[]', 'null', '{"type":3}', '{}', '{"type":"b"}'] });
    f.emit({ type: 'lines', id: f.id() + 1, lines: ['{"type":"other"}'] });
    expect(seen).toEqual([{ type: 'a', x: 1 }, { type: 'b' }]);
  });

  it('writes JSON lines and stops only while a process runs', async () => {
    const f = fakeNative();
    const t = createElectronTransport(f.native);
    t.onExit(() => {});
    t.send({ a: 1 });
    t.stop();
    await t.start(OPTS);
    t.send({ a: 'x\ny' });
    t.stop();
    f.emit({ type: 'exit', id: f.id(), code: 0, signal: null });
    t.send({ b: 1 });
    expect(f.native.write.mock.calls).toEqual([[f.id(), '{"a":"x\\ny"}']]);
    expect(f.native.stop.mock.calls).toEqual([[f.id()]]);
  });

  it('reports the exit with the last 4,000 characters of stderr', async () => {
    const f = fakeNative();
    const t = createElectronTransport(f.native);
    const exits: unknown[] = [];
    t.onExit((e) => exits.push(e));
    await t.start(OPTS);
    f.emit({ type: 'stderr', id: f.id(), text: 'x'.repeat(3999) });
    f.emit({ type: 'stderr', id: f.id(), text: 'end' });
    f.emit({ type: 'exit', id: f.id(), code: 1, signal: null });
    expect(exits).toEqual([{ code: 1, signal: null, stderr: 'x'.repeat(3997) + 'end' }]);
  });

  it('uses a new id for each process and transport, and ignores a replaced one', async () => {
    const f = fakeNative();
    const t = createElectronTransport(f.native);
    const exits: unknown[] = [];
    t.onExit((e) => exits.push(e));
    await t.start(OPTS);
    await t.start(OPTS);
    await createElectronTransport(f.native).start(OPTS);
    expect(new Set(f.native.start.mock.calls.map((c) => c[0])).size).toBe(3);
    f.emit({ type: 'exit', id: f.id(0), code: 0, signal: null });
    expect(exits).toEqual([]);
  });

  it('passes a failed start on and unsubscribes with the last listener', async () => {
    const f = fakeNative();
    const t = createElectronTransport(f.native);
    const offs = [t.onMessage(() => {}), t.onExit(() => {})];
    f.native.start.mockRejectedValueOnce(new Error('no CLI'));
    await expect(t.start(OPTS)).rejects.toThrow('no CLI');
    t.send({});
    expect(f.native.write).not.toHaveBeenCalled();
    offs[0]();
    expect(f.listeners.size).toBe(1);
    offs[1]();
    expect(f.listeners.size).toBe(0);
  });

  it('binds checkpoints to one vault', async () => {
    const { native } = fakeNative();
    const c = createCheckpoints(native, 'v');
    expect(await c.snapshot()).toBe('c1');
    await c.changes('a', 'b');
    await c.read('a', 'x.md');
    expect(await c.restore('a', ['a.md'])).toEqual(['a.md']);
    expect(native.checkpoint.snapshot).toHaveBeenCalledWith('v');
    expect(native.checkpoint.changes).toHaveBeenCalledWith('v', 'a', 'b');
    expect(native.checkpoint.read).toHaveBeenCalledWith('v', 'a', 'x.md');
    expect(native.checkpoint.restore).toHaveBeenCalledWith('v', 'a', ['a.md']);
  });
});
