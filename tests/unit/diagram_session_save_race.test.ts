// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `getXml` answers come from this queue, so a test decides when each serialization finishes. */
const xmlQueue: { resolve: (xml: string) => void; promise: Promise<string> }[] = [];
function nextXml(): { resolve: (xml: string) => void; promise: Promise<string> } {
  let resolve!: (xml: string) => void;
  const promise = new Promise<string>((r) => (resolve = r));
  const d = { resolve, promise };
  xmlQueue.push(d);
  return d;
}

vi.mock('@/features/diagrams/engine', () => {
  class FakeEngine {
    element = document.createElement('iframe');
    ready = Promise.resolve();
    onLost: (() => void) | null = null;
    disposed = false;
    on() {
      return () => {};
    }
    call(method: string) {
      if (method === 'getXml') return (xmlQueue.shift() ?? nextXml()).promise;
      return Promise.resolve(undefined);
    }
    dispose() {
      this.disposed = true;
    }
  }
  return { EngineFrame: FakeEngine, parkEngine: () => true, prewarmEngine: () => {}, takeSpareEngine: () => null };
});

const { DiagramSession } = await import('@/features/diagrams/session');

const PATH = 'Race.drawio';
const xml = (label: string) => `<mxfile><diagram id="p" name="P"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="${label}" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>`;

interface Harness {
  files: Map<string, string>;
  writes: string[];
  notices: string[];
  online: boolean;
  connect(): void;
  app: unknown;
}

function harness(): Harness {
  const files = new Map([[PATH, xml('v0')]]);
  const listeners = new Set<(id: string, st: { state: string }) => void>();
  const h: Harness = {
    files,
    writes: [],
    notices: [],
    online: false,
    connect() {
      h.online = true;
      for (const cb of [...listeners]) cb('vault', { state: 'connected' });
    },
    app: null,
  };
  const offline = () => Object.assign(new Error('EDISCONNECTED: offline'), { code: 'EDISCONNECTED' });
  const vault = {
    fs: { kind: 'remote', vault: { id: 'vault' } },
    on: () => () => {},
    read: async (p: string) => {
      if (!h.online) throw offline();
      const t = files.get(p);
      if (t === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return t;
    },
    modify: async (p: string, data: string) => {
      if (!h.online) throw offline();
      files.set(p, data);
      h.writes.push(data);
    },
    create: async (p: string, data: string) => {
      files.set(p, data);
    },
    findCaseInsensitive: (p: string) => (files.has(p) ? { path: p } : null),
  };
  h.app = {
    vault,
    commands: { on: () => () => {} },
    ui: { notice: (m: string) => h.notices.push(m) },
  };
  Object.defineProperty(window, 'tesseraNative', {
    configurable: true,
    value: {
      remote: {
        onStatus: (cb: (id: string, st: { state: string }) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        status: async () => ({ state: h.online ? 'connected' : 'disconnected' }),
      },
    },
  });
  return h;
}

type Internals = {
  set: { loaded: (v: boolean) => void };
  lastSaved: string | null;
  scheduleSave(): void;
  flush(): Promise<void>;
  saving: Promise<void>;
  dispose(): void;
};

function open(h: Harness): Internals {
  const s = new DiagramSession(h.app as never, PATH, document.createElement('div')) as unknown as Internals;
  s.set.loaded(true);
  s.lastSaved = xml('v0');
  return s;
}

/** Lets every queued promise chain run to the end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe('diagram saves on a remote vault that reconnects', () => {
  beforeEach(() => {
    xmlQueue.length = 0;
  });
  afterEach(() => {
    delete (window as { tesseraNative?: unknown }).tesseraNative;
  });

  it('keeps the newer text when the connection returns while a second save is in flight', async () => {
    const h = harness();
    const s = open(h);
    // First save: serialized, finds the server offline, keeps its text for a retry.
    nextXml().resolve(xml('v1'));
    s.scheduleSave();
    await s.flush();
    await settle();
    expect(h.writes).toEqual([]);

    // Second save: its serialization is still running when the connection returns.
    const second = nextXml();
    s.scheduleSave();
    const flushing = s.flush();
    h.connect();
    second.resolve(xml('v2'));
    await flushing;
    await settle();
    await s.saving;
    await settle();

    expect(h.files.get(PATH)).toBe(xml('v2'));
    expect(h.writes.at(-1)).toBe(xml('v2'));
    expect([...h.files.keys()]).toEqual([PATH]);
    expect(h.notices).toEqual([]);
  });

  it('keeps the newer text when the tab closes during the second save and the connection returns', async () => {
    const h = harness();
    const s = open(h);
    nextXml().resolve(xml('v1'));
    s.scheduleSave();
    await s.flush();
    await settle();

    const second = nextXml();
    s.scheduleSave();
    void s.flush();
    s.dispose();
    second.resolve(xml('v2'));
    await settle();
    // The second save also found the server offline; both texts wait for the connection.
    expect(h.writes).toEqual([]);
    h.connect();
    await settle();
    await s.saving;
    await settle();

    expect(h.files.get(PATH)).toBe(xml('v2'));
    expect(h.writes).toEqual([xml('v2')]);
    expect([...h.files.keys()]).toEqual([PATH]);
  });

  it('keeps the newer text when the tab closes and the connection returns before the second save reads the diagram', async () => {
    const h = harness();
    const s = open(h);
    nextXml().resolve(xml('v1'));
    s.scheduleSave();
    await s.flush();
    await settle();

    const second = nextXml();
    s.scheduleSave();
    void s.flush();
    s.dispose();
    h.connect();
    await settle();
    second.resolve(xml('v2'));
    await settle();
    await s.saving;
    await settle();

    expect(h.files.get(PATH)).toBe(xml('v2'));
    expect(h.writes).toEqual([xml('v2')]);
    expect([...h.files.keys()]).toEqual([PATH]);
    expect(h.notices).toEqual([]);
  });

  it('writes an offline text once the connection returns after the tab closed', async () => {
    const h = harness();
    const s = open(h);
    nextXml().resolve(xml('v1'));
    s.scheduleSave();
    s.dispose();
    await settle();
    expect(h.writes).toEqual([]);
    h.connect();
    await settle();
    await s.saving;
    await settle();
    expect(h.files.get(PATH)).toBe(xml('v1'));
    expect(h.writes).toEqual([xml('v1')]);
  });
});
