import { ENGINE_CATALOG } from './catalog';
import { createNativeEngine } from './native';
import { createTestEngine } from './testEngine';
import { engineStanding, isNeural, rankSpeed, SupersededError, type Engine, type EngineEntry, type EngineInfo, type LoadProgress } from './types';
import { createSystemEngine, hasWebSpeech } from './webSpeech';

/** Turns on the hidden test engine. Set by automated tests only. */
export const TEST_ENGINE_FLAG = 'tessera:read-aloud-test-engine';

export function testEngineEnabled(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(TEST_ENGINE_FLAG) === '1';
  } catch {
    return false;
  }
}

/** Renderer engines by id. A neural engine that runs in a worker adds its loader here. */
const RENDERER: Record<string, { available: () => boolean; create: () => Promise<Engine> }> = {
  system: { available: hasWebSpeech, create: async () => createSystemEngine() },
  'test-tones': { available: testEngineEnabled, create: async () => createTestEngine() },
  // The main process offers Phonon once its files are installed; it serves them to the worker.
  phonon: { available: () => !!nativeIds?.has('phonon'), create: async () => (await import('./phonon/engine')).createPhononEngine(infoOf('phonon')!) },
};

/** Engines the main process can run, as reported by it. Empty in the web build. */
let nativeIds: Set<string> | null = null;
/** Engines a lab folder describes in its `engines.json`; the main process validated them. */
let labInfos = new Map<string, EngineInfo>();
let nativeRefresh: Promise<void> | null = null;

export function refreshNativeEngines(): Promise<void> {
  const native = window.tesseraNative?.readAloud;
  nativeRefresh = (async () => {
    const offers = native ? await native.engines().catch(() => []) : [];
    const ids = new Set<string>();
    const infos = new Map<string, EngineInfo>();
    for (const offer of offers) {
      if (typeof offer === 'string') ids.add(offer);
      else if (offer && typeof offer.id === 'string' && !ENGINE_CATALOG.some((e) => e.id === offer.id)) {
        ids.add(offer.id);
        infos.set(offer.id, { ...offer, runtime: 'helper', output: 'pcm', files: [], voiceLab: true });
      }
    }
    nativeIds = ids;
    labInfos = infos;
  })();
  return nativeRefresh;
}

/** The built-in catalog and the lab engines last reported by the main process. */
function allInfos(): EngineInfo[] {
  return [...ENGINE_CATALOG, ...labInfos.values()];
}

/**
 * Resolves once the main process has said which engines it runs. The first read of a session
 * starts while that answer is still on its way over IPC, and must not fall back for want of it.
 */
export function nativeEnginesKnown(): Promise<void> {
  return nativeRefresh ?? refreshNativeEngines();
}

export function engineEntries(): EngineEntry[] {
  const native = typeof window !== 'undefined' ? window.tesseraNative?.readAloud : undefined;
  return allInfos().flatMap((info): EngineEntry[] => {
    if (info.runtime === 'renderer') {
      const r = RENDERER[info.id];
      if (!r) return [];
      // Downloads need the desktop app's download manager.
      const available = () => r.available() && (info.files.length === 0 || !!native);
      return [{ info, available, create: r.create }];
    }
    if (!native) return [];
    return [{ info, available: () => !!nativeIds?.has(info.id), create: async () => createNativeEngine(info, native) }];
  });
}

/** Engines to show in settings and pickers. */
export function visibleEngines(): EngineEntry[] {
  return engineEntries().filter((e) => e.available() && (!e.info.hidden || testEngineEnabled()));
}

/**
 * The engine a user who never picked one starts with: the recommended downloadable engine once
 * its files are installed, else the fastest steady neural engine on offer, else none (the system
 * voices). `budgets` holds figures measured on this Mac.
 */
export function trialDefaultEngine(budgets: Record<string, EngineInfo['budget']> = {}): string | undefined {
  const neural = visibleEngines().map((e) => e.info).filter(isNeural);
  const recommended = neural.find((i) => i.recommended);
  if (recommended) return recommended.id;
  const steady = neural.filter((i) => engineStanding(i, budgets[i.id] ?? i.budget) === 'steady');
  return steady.sort((a, b) => rankSpeed(b, budgets[b.id] ?? b.budget) - rankSpeed(a, budgets[a.id] ?? a.budget))[0]?.id;
}

/** Holds at most one loaded engine: acquiring another releases the previous one first. */
export class EngineSlot {
  private current: { id: string; engine: Engine } | null = null;
  private pending: Promise<Engine> | null = null;
  private pendingId: string | null = null;
  private pendingEngine: Engine | null = null;
  /** Counts acquires, so a load that a later choice replaced never becomes the current engine. */
  private gen = 0;

  get loadedId(): string | null {
    return this.current?.id ?? null;
  }

  async acquire(id: string, onProgress?: (p: LoadProgress) => void): Promise<Engine> {
    if (this.current?.id === id) return this.current.engine;
    if (this.pending && this.pendingId === id) return this.pending;
    const entry = engineEntries().find((e) => e.info.id === id);
    if (!entry || !entry.available()) throw new Error(`The engine "${id}" is not available here.`);
    const gen = ++this.gen;
    const pending = (async () => {
      await this.release();
      if (gen !== this.gen) throw new SupersededError();
      const engine = await entry.create();
      if (gen === this.gen) this.pendingEngine = engine;
      await engine.load(onProgress);
      if (gen !== this.gen) throw new SupersededError();
      this.current = { id, engine };
      return engine;
    })();
    this.pendingId = id;
    this.pending = pending;
    try {
      return await pending;
    } finally {
      if (this.pending === pending) {
        this.pending = null;
        this.pendingId = null;
        this.pendingEngine = null;
      }
    }
  }

  /** Drops a load that never finished and releases what it holds, so the next acquire starts over. */
  async abandon(): Promise<void> {
    const engine = this.pendingEngine;
    this.gen++;
    this.pending = null;
    this.pendingId = null;
    this.pendingEngine = null;
    await Promise.all([this.release(), engine?.unload().catch(() => {})]);
  }

  async release(): Promise<void> {
    const c = this.current;
    this.current = null;
    if (c) await c.engine.unload().catch(() => {});
  }
}

export function infoOf(id: string): EngineInfo | undefined {
  return ENGINE_CATALOG.find((e) => e.id === id) ?? labInfos.get(id);
}
