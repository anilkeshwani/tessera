import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { OnlinePoll } from '../../electron/remote/onlinePoll';
import { RemoteVaults } from '../../electron/remote/manager';
import type { SpawnFn } from '../../electron/remote/connection';
import { tempDir } from './remote_testkit';

describe('OnlinePoll', () => {
  afterEach(() => void vi.useRealTimers());

  it('polls only while active and reconnects when the network returns', async () => {
    vi.useFakeTimers();
    let online = false;
    const isOnline = vi.fn(() => online);
    const back = vi.fn();
    const poll = new OnlinePoll(isOnline, back, 5000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(isOnline).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    poll.setActive(true);
    poll.setActive(true);
    expect(vi.getTimerCount()).toBe(1);
    online = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(back).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(back).toHaveBeenCalledTimes(1);
    poll.setActive(false);
    expect(poll.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('seeds the state at each start, so a drop while stopped does not reconnect on restart', async () => {
    vi.useFakeTimers();
    let online = true;
    const back = vi.fn();
    const poll = new OnlinePoll(() => online, back, 5000);
    poll.setActive(true);
    online = false;
    await vi.advanceTimersByTimeAsync(5000);
    poll.setActive(false);
    online = true;
    poll.setActive(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(back).not.toHaveBeenCalled();
    poll.setActive(false);
  });
});

describe('RemoteVaults.openCount', () => {
  it('counts vaults from the first window that uses one to the release of the last', async () => {
    const refused: SpawnFn = (() => spawn('sh', ['-c', 'echo "ssh: connect to host h port 22: Connection refused" >&2; exit 255'], { stdio: ['pipe', 'pipe', 'pipe'] })) as unknown as SpawnFn;
    const m = new RemoteVaults({
      cacheDir: tempDir('tessera-rcache-'),
      bundlePath: '/nonexistent/tessera-server.mjs',
      appVersion: 'test',
      vault: (id) => ({ id, host: 'h', path: '/srv/notes' }),
      send: () => {},
      spawn: refused,
      firstRetryMs: 60_000,
    });
    const counts: number[] = [];
    m.onStatus(() => counts.push(m.openCount));
    try {
      expect(m.openCount).toBe(0);
      m.watchStart(1, 'vault-0001');
      m.watchStart(2, 'vault-0001');
      m.watchStart(1, 'vault-0002');
      expect(m.openCount).toBe(2);
      m.release(1);
      expect(m.openCount).toBe(1);
      m.release(2);
      expect(m.openCount).toBe(0);
      expect(counts.at(-1)).toBe(0);
    } finally {
      m.closeAll();
    }
  });
});
