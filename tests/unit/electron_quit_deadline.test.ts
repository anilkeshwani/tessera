import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app, BrowserWindow, ipcMain } from 'electron';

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

const contents = Object.assign(new EventEmitter(), {
  id: 1,
  isDestroyed: () => false,
  isLoadingMainFrame: () => false,
  send: vi.fn(),
});
const win = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
let exited: boolean;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  exited = false;
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([win]);
  vi.mocked(app.exit).mockImplementation(() => {
    exited = true;
    contents.emit('destroyed');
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
  await import('../../electron/main');
});

afterEach(() => {
  app.removeAllListeners();
  ipcMain.removeAllListeners();
  contents.removeAllListeners();
  vi.useRealTimers();
});

it('exits within five seconds when the renderer never answers repeated quit requests', async () => {
  app.quit();
  await vi.advanceTimersByTimeAsync(4000);
  app.quit();
  expect(contents.send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(999);
  expect(exited).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(exited).toBe(true);
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(ipcMain.listenerCount('tessera:flush-done')).toBe(0);
  expect(contents.listenerCount('destroyed')).toBe(0);
  expect(contents.listenerCount('render-process-gone')).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('finishes early after one valid acknowledgement and cancels the quit deadline', async () => {
  app.quit();
  app.quit();
  const [channel, token] = contents.send.mock.calls[0];
  expect(channel).toBe('tessera:flush');
  ipcMain.emit('tessera:flush-done', { sender: { id: 2 } }, token);
  ipcMain.emit('tessera:flush-done', { sender: contents }, 'wrong-token');
  await vi.advanceTimersByTimeAsync(1);
  expect(exited).toBe(false);
  ipcMain.emit('tessera:flush-done', { sender: contents }, token);
  await vi.advanceTimersByTimeAsync(1);
  expect(exited).toBe(true);
  expect(contents.send).toHaveBeenCalledTimes(1);
  expect(app.exit).not.toHaveBeenCalled();
  expect(ipcMain.listenerCount('tessera:flush-done')).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
