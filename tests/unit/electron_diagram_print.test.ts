import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type FakeWindow = { destroyed: boolean; loadURL: ReturnType<typeof vi.fn>; destroy: () => void };
const state = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  construct: null as null | (() => void),
  load: null as null | (() => Promise<void>),
  handler: null as null | ((req: { url: string }) => Response),
}));

vi.mock('electron', () => {
  class BrowserWindow {
    destroyed = false;
    loadURL = vi.fn(() => state.load?.() ?? Promise.resolve());
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      printToPDF: vi.fn(async () => Buffer.from('%PDF-1.7')),
    };
    constructor() {
      state.construct?.();
      state.windows.push(this as unknown as FakeWindow);
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const ses = {
    protocol: { handle: (_scheme: string, fn: (req: { url: string }) => Response) => { state.handler = fn; } },
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
  };
  return { app: { isPackaged: true }, BrowserWindow, session: { fromPartition: () => ses } };
});

const opts = { width: 8.5, height: 11, background: false };
const doc = '<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg></body></html>';

function useBomb(depth: number): string {
  let defs = '<g id="a0"><rect width="1" height="1"/></g>';
  for (let i = 1; i <= depth; i++) defs += `<g id="a${i}"><use href="#a${i - 1}"/><use href="#a${i - 1}"/></g>`;
  return `<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg"><defs>${defs}</defs><use href="#a${depth}"/></svg></body></html>`;
}

beforeEach(() => {
  vi.resetModules();
  state.windows = [];
  state.construct = null;
  state.load = null;
  state.handler = null;
});
afterEach(() => vi.useRealTimers());

const load = async () => (await import('../../electron/diagramPrint')).printDiagramPdf;

it('prints a document and destroys its window', async () => {
  const print = await load();
  const pdf = await print(doc, opts);
  expect(new TextDecoder().decode(pdf.subarray(0, 5))).toBe('%PDF-');
  expect(state.windows.every((w) => w.destroyed)).toBe(true);
});

it('refuses a use bomb without opening a window', async () => {
  const print = await load();
  await expect(print(useBomb(18), opts)).rejects.toThrow();
  expect(state.windows).toHaveLength(0);
});

it('limits the document by UTF-8 bytes', async () => {
  const print = await load();
  // 22 million three-byte characters are under the limit in UTF-16 units and over it in bytes.
  const wide = `<!doctype html><p>${'€'.repeat(22 * 1024 * 1024)}</p>`;
  await expect(print(wide, opts)).rejects.toThrow(/too large/);
  expect(state.windows).toHaveLength(0);
});

it('gives up on a load that never settles and destroys the window', async () => {
  vi.useFakeTimers();
  state.load = () => new Promise(() => {});
  const print = await load();
  const job = print(doc, opts);
  const failed = expect(job).rejects.toThrow(/took too long/);
  await vi.advanceTimersByTimeAsync(31_000);
  await failed;
  expect(state.windows).toHaveLength(1);
  expect(state.windows[0].destroyed).toBe(true);
  // The job's document is gone and a later print runs.
  expect(state.handler!({ url: 'tessera-print://job1/' }).status).toBe(404);
  vi.useRealTimers();
  state.load = null;
  await expect(print(doc, opts)).resolves.toBeInstanceOf(Uint8Array);
});

it('runs one print at a time', async () => {
  let release!: () => void;
  state.load = () => new Promise<void>((resolve) => { release = resolve; });
  const print = await load();
  const first = print(doc, opts);
  await expect(print(doc, opts)).rejects.toThrow(/already running/);
  release();
  await expect(first).resolves.toBeInstanceOf(Uint8Array);
});

it('forgets the job when the window cannot be created', async () => {
  state.construct = () => { throw new Error('no window'); };
  const print = await load();
  await expect(print(doc, opts)).rejects.toThrow(/no window/);
  expect(state.handler!({ url: 'tessera-print://job1/' }).status).toBe(404);
  state.construct = null;
  await expect(print(doc, opts)).resolves.toBeInstanceOf(Uint8Array);
});
