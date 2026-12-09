import path from 'node:path';
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import { catalogEntry } from '../../src/features/readAloud/engines/catalog';
import type { SynthEvent } from '../../src/features/readAloud/engines/types';
import { ModelDownloads } from './downloads';
import { HelperHost } from './helperHost';
import type { ReadAloudHost, SynthHandle } from './host';

/**
 * Read aloud in the main process: model downloads and engines that run here or in a helper process.
 * The renderer names an engine by id; URLs, file names and commands come only from this side.
 */

/** Starts the host of a main or helper engine. A later adapter adds its engine here. */
export type HostFactory = (modelDir: string) => ReadAloudHost;

/**
 * The fake helper used by automated tests, enabled only when an unpackaged build gets the script
 * path through the environment. It runs with Electron's own Node, so it needs nothing installed.
 */
export const TEST_HELPER_ENV = 'TESSERA_READ_ALOUD_TEST_HELPER';

export interface ReadAloudIpcDeps {
  handle<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>): void;
  on(channel: string, fn: (e: IpcMainEvent, ...args: unknown[]) => void): void;
  userData: string;
  /** Extra hosts by engine id, for tests and later adapters. */
  hosts?: Record<string, HostFactory>;
  log?: (line: string) => void;
}

export function testHelperHosts(env: NodeJS.ProcessEnv, packaged: boolean, execPath: string, log?: (line: string) => void): Record<string, HostFactory> {
  const script = env[TEST_HELPER_ENV];
  if (!script || packaged) return {};
  return {
    'test-helper': () => new HelperHost({ engineId: 'test-helper', command: execPath, args: [script, 'test-helper'], env: { ELECTRON_RUN_AS_NODE: '1' } }, { log }),
  };
}

const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function engineId(v: unknown): string {
  if (typeof v !== 'string' || !ENGINE_ID.test(v) || !catalogEntry(v)) throw new Error('Unknown read aloud engine');
  return v;
}

function text(v: unknown, what: string, max = 20_000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be a string of at most ${max} characters`);
  return v;
}

export function registerReadAloudIpc(deps: ReadAloudIpcDeps): { menuItems(wc: WebContents, selection: boolean): MenuItemConstructorOptions[]; dispose(): Promise<void> } {
  const hosts: Record<string, HostFactory> = { ...(deps.hosts ?? {}) };
  const downloads = new ModelDownloads({
    root: path.join(deps.userData, 'read-aloud', 'models'),
    files: (id) => catalogEntry(id)?.files,
  });
  const aborts = new Map<string, AbortController>();
  let current: { id: string; host: ReadAloudHost; ready: Promise<{ sampleRate: number; voices: unknown[] }> } | null = null;
  const requests = new Map<string, SynthHandle>();
  const menuOn = new Set<number>();
  const menuTarget = new Map<number, { at: number; text: boolean }>();

  const stopCurrent = async () => {
    const c = current;
    current = null;
    for (const h of requests.values()) h.cancel();
    requests.clear();
    if (c) await c.host.stop().catch(() => {});
  };

  deps.handle('read-aloud:engines', () => Object.keys(hosts).filter((id) => !!catalogEntry(id)));

  deps.handle('read-aloud:files', (_e, id: unknown) => downloads.status(engineId(id)));

  deps.handle('read-aloud:download', async (e, id: unknown) => {
    const eid = engineId(id);
    const ctrl = new AbortController();
    aborts.set(eid, ctrl);
    try {
      await downloads.download(eid, (p) => !e.sender.isDestroyed() && e.sender.send('tessera:read-aloud-progress', p), ctrl.signal);
    } finally {
      if (aborts.get(eid) === ctrl) aborts.delete(eid);
    }
  });

  deps.handle('read-aloud:model-file', async (_e, id: unknown, name: unknown) => {
    const buf = await downloads.read(engineId(id), text(name, 'file name', 200));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  deps.handle('read-aloud:cancel-download', (_e, id: unknown) => {
    aborts.get(engineId(id))?.abort();
  });

  deps.handle('read-aloud:remove-files', async (_e, id: unknown) => {
    const eid = engineId(id);
    if (current?.id === eid) await stopCurrent();
    await downloads.remove(eid);
  });

  deps.handle('read-aloud:load', async (_e, id: unknown) => {
    const eid = engineId(id);
    const make = hosts[eid];
    if (!make) throw new Error('This engine cannot run here');
    if (current?.id === eid) return current.ready;
    // One engine holds memory at a time.
    await stopCurrent();
    const info = catalogEntry(eid)!;
    const dir = info.files.length ? downloads.dir(eid) : '';
    if (info.files.length && !(await downloads.status(eid)).complete) throw new Error('The model files are not downloaded');
    const host = make(dir);
    const ready = (async () => {
      const r = await host.start();
      await host.load(dir);
      return r;
    })();
    current = { id: eid, host, ready };
    try {
      return await ready;
    } catch (err) {
      if (current?.host === host) await stopCurrent();
      throw err;
    }
  });

  deps.handle('read-aloud:unload', () => stopCurrent());

  deps.handle('read-aloud:synthesize', (e, rid: unknown, id: unknown, body: unknown, voice: unknown, context: unknown) => {
    const requestId = text(rid, 'request id', 100);
    const eid = engineId(id);
    if (current?.id !== eid || !current.host.running) throw new Error('The engine is not loaded');
    const ctx = context && typeof context === 'object' ? (context as { before?: unknown; after?: unknown }) : undefined;
    const handle = current.host.synthesize(requestId, text(body, 'text'), text(voice, 'voice', 200), ctx ? { before: typeof ctx.before === 'string' ? ctx.before.slice(0, 2000) : undefined, after: typeof ctx.after === 'string' ? ctx.after.slice(0, 2000) : undefined } : undefined);
    requests.set(requestId, handle);
    const send = (ev: SynthEvent | { type: 'done' } | { type: 'error'; message: string }) => {
      if (!e.sender.isDestroyed()) e.sender.send('tessera:read-aloud-event', requestId, ev);
    };
    void (async () => {
      try {
        for await (const ev of handle.events) send(ev);
        send({ type: 'done' });
      } catch (err) {
        send({ type: 'error', message: (err as Error).message });
      } finally {
        requests.delete(requestId);
      }
    })();
  });

  deps.on('read-aloud:cancel', (_e, rid) => {
    if (typeof rid === 'string') requests.get(rid)?.cancel();
  });

  deps.on('read-aloud:context-menu', (e, on) => {
    if (on) menuOn.add(e.sender.id);
    else menuOn.delete(e.sender.id);
  });

  deps.on('read-aloud:menu-target', (e, isText) => {
    menuTarget.set(e.sender.id, { at: Date.now(), text: isText === true });
  });

  return {
    /** Entries for the native context menu when the click was on note text. */
    menuItems(wc, selection) {
      const t = menuTarget.get(wc.id);
      if (!menuOn.has(wc.id) || !t || !t.text || Date.now() - t.at > 2000) return [];
      const run = (id: string) => () => wc.send('tessera:command', id);
      return selection
        ? [{ label: 'Read Selection Aloud', click: run('read-aloud:read-from-here') }]
        : [
            { label: 'Read Aloud from Here', click: run('read-aloud:read-from-here') },
            { label: 'Read Section Aloud', click: run('read-aloud:read-section-here') },
          ];
    },
    dispose: stopCurrent,
  };
}
