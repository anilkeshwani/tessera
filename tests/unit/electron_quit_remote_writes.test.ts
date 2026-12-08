import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, BrowserWindow, ipcMain } from 'electron';
import { REMOTE_WRITE_WAIT_MS, WriteTracker } from '../../electron/writeTracker';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => true,
      whenReady: () => new Promise(() => {}),
      quit: vi.fn(),
      exit: vi.fn(),
    }),
    BrowserWindow: { getAllWindows: vi.fn() },
    ipcMain: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged: vi.fn() },
  };
});

const never = () => new Promise<never>(() => {});

describe('WriteTracker', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('stops waiting for a hung remote write after the remote wait', async () => {
    const t = new WriteTracker();
    void t.track(1, never(), true);
    let done = false;
    void t.settle().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(t.waiting()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts the remote wait once across successive waits', async () => {
    const t = new WriteTracker();
    void t.track(1, never(), true);
    void t.settle(1);
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS / 2);
    let done = false;
    void t.settle().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS / 2);
    expect(done).toBe(true);
  });

  it('waits for local writes until they finish, also next to a hung remote write', async () => {
    const t = new WriteTracker();
    let finish!: () => void;
    void t.track(1, never(), true);
    void t.track(1, new Promise<void>((r) => (finish = r)), false);
    let done = false;
    void t.settle().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS * 10);
    expect(done).toBe(false);
    expect(t.waiting()).toBe(true);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it('waits for a remote write that finishes in time and for writes started meanwhile', async () => {
    const t = new WriteTracker();
    let first!: () => void;
    let second!: () => void;
    void t.track(1, new Promise<void>((r) => (first = r)), true);
    let done = false;
    void t.settle().then(() => (done = true));
    void t.track(1, new Promise<void>((r) => (second = r)), false);
    first();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    second();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});

describe('quitting with a write in flight', () => {
  const contents = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: vi.fn(),
  });
  const win = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
  let exited: boolean;
  let tracker: WriteTracker;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.clearAllMocks();
    exited = false;
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([win]);
    vi.mocked(app.exit).mockImplementation(() => {
      exited = true;
      app.emit('quit');
    });
    vi.mocked(app.quit).mockImplementation(() => {
      const event = { preventDefault: vi.fn() };
      app.emit('before-quit', event);
      if (event.preventDefault.mock.calls.length) return;
      app.emit('will-quit', event);
      if (event.preventDefault.mock.calls.length) return;
      exited = true;
      app.emit('quit');
    });
    tracker = (await import('../../electron/main')).pendingWrites;
  });

  afterEach(() => {
    app.removeAllListeners();
    ipcMain.removeAllListeners();
    contents.removeAllListeners();
    vi.useRealTimers();
  });

  const ack = () => {
    const [, token] = contents.send.mock.calls[0];
    ipcMain.emit('tessera:flush-done', { sender: contents }, token);
  };

  it('quits after the remote wait when a remote write hangs', async () => {
    void tracker.track(1, never(), true);
    app.quit();
    ack();
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS - 1);
    expect(exited).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(exited).toBe(true);
    expect(app.exit).not.toHaveBeenCalled();
  });

  it('keeps waiting for a hung local write until the five second deadline', async () => {
    void tracker.track(1, never(), false);
    app.quit();
    ack();
    await vi.advanceTimersByTimeAsync(4999);
    expect(exited).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(exited).toBe(true);
    expect(app.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('waits for a local write that finishes after the remote wait', async () => {
    let finish!: () => void;
    void tracker.track(1, never(), true);
    void tracker.track(1, new Promise<void>((r) => (finish = r)), false);
    app.quit();
    ack();
    await vi.advanceTimersByTimeAsync(REMOTE_WRITE_WAIT_MS + 1000);
    expect(exited).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(exited).toBe(true);
    expect(app.exit).not.toHaveBeenCalled();
  });
});
