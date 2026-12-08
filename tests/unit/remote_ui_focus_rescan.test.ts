import { describe, expect, it, vi } from 'vitest';
import { createFocusRescan, FOCUS_RESCAN_MIN_MS } from '../../src/features/remote/focusRescan';
import { createRemoteStatusStore } from '../../src/features/remote/remoteStatusStore';
import type { RemoteVaultStatus, TesseraNative } from '../../src/platform/tesseraNative';

function setup(connected = true) {
  let t = 1_000_000;
  const rescan = vi.fn(async () => {});
  const state = { connected };
  const onFocus = createFocusRescan({ isConnected: () => state.connected, rescan, now: () => t });
  return { onFocus, rescan, state, advance: (ms: number) => (t += ms) };
}

describe('rescan on window focus', () => {
  it('rescans on the first focus', () => {
    const s = setup();
    s.onFocus();
    expect(s.rescan).toHaveBeenCalledTimes(1);
  });

  it('allows one rescan per ten seconds', () => {
    const s = setup();
    s.onFocus();
    s.advance(FOCUS_RESCAN_MIN_MS - 1);
    s.onFocus();
    expect(s.rescan).toHaveBeenCalledTimes(1);
    s.advance(1);
    s.onFocus();
    expect(s.rescan).toHaveBeenCalledTimes(2);
  });

  it('does nothing while the vault is not connected, and does not start the clock', () => {
    const s = setup(false);
    s.onFocus();
    expect(s.rescan).not.toHaveBeenCalled();
    s.state.connected = true;
    s.onFocus();
    expect(s.rescan).toHaveBeenCalledTimes(1);
  });

  it('survives a failing rescan', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onFocus = createFocusRescan({ isConnected: () => true, rescan: () => Promise.reject(new Error('down')) });
    expect(() => onFocus()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('remote status store', () => {
  const st = (state: RemoteVaultStatus['state'], pending = 0): RemoteVaultStatus => ({ state, pending, stderr: [] });
  function fakeRemote(initial: Promise<RemoteVaultStatus>) {
    let cb: (id: string, s: RemoteVaultStatus) => void = () => {};
    const off = vi.fn();
    const remote = { status: vi.fn(() => initial), onStatus: (c: typeof cb) => ((cb = c), off) } as unknown as NonNullable<TesseraNative['remote']>;
    return { remote, emit: (id: string, s: RemoteVaultStatus) => cb(id, s), off };
  }

  it('asks once for the current status', async () => {
    const f = fakeRemote(Promise.resolve(st('connected')));
    const store = createRemoteStatusStore(f.remote, 'v1');
    await Promise.resolve();
    await Promise.resolve();
    expect(store.status()?.state).toBe('connected');
    expect(f.remote.status).toHaveBeenCalledTimes(1);
  });

  it('keeps an event that arrived before the answer, and ignores other vaults', async () => {
    let resolve!: (s: RemoteVaultStatus) => void;
    const f = fakeRemote(new Promise((r) => (resolve = r)));
    const store = createRemoteStatusStore(f.remote, 'v1');
    f.emit('other', st('failed'));
    expect(store.status()).toBeNull();
    f.emit('v1', st('offline', 2));
    resolve(st('connecting'));
    await Promise.resolve();
    await Promise.resolve();
    expect(store.status()).toMatchObject({ state: 'offline', pending: 2 });
    store.dispose();
    expect(f.off).toHaveBeenCalled();
  });
});
