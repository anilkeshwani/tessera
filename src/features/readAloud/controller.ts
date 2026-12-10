import { batch, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { stem } from '@/core/path';
import { openDocs } from '@/editor/doc/openDocs';
import { EngineSlot, infoOf, nativeEnginesKnown, trialDefaultEngine, visibleEngines } from './engines/registry';
import { EngineLoadError, isNeural, type Engine, type VoiceInfo } from './engines/types';
import { WebAudioOut, type AudioOut } from './player/audioOut';
import { mapUnits, nextAfter } from './player/reanchor';
import { durationCheck, recognitionCheck } from './player/recognitionCheck';
import { PcmSession, SpeakerSession, type Session } from './player/session';
import { clampRate, engineChosen, readSettings, writeSettings } from './settings';
import type { ChunkPolicy } from './engines/types';
import { chunkModeOf, chunkPolicyFor, type ChunkMode } from './text/chunkModes';
import { speechText } from './text/sanitize';
import { prepareNote, sectionRange, unitAt, unitsInRange } from './text/prepare';
import type { SpokenUnit } from './text/types';

/** Engines that sometimes laugh or invent speech within a normal length; their takes get the duration check. */
const SUSPECT_PRONE = new Set(['lab-qwen3', 'lab-voxtral']);

export type ReadStatus = 'idle' | 'starting' | 'loading' | 'playing' | 'paused';

export type ReadTarget =
  | { kind: 'note'; path: string }
  | { kind: 'offset'; path: string; offset: number }
  | { kind: 'section'; path: string; offset: number }
  | { kind: 'selection'; path: string; from: number; to: number };

/** Characters per second at 1x before any audio has been measured. */
const DEFAULT_CPS = 15;
const EDIT_DEBOUNCE_MS = 250;
/** A loaded engine stays in memory this long after reading stops, so the next start is quick. */
export const KEEP_WARM_MS = 5 * 60_000;
/**
 * Longer than the main process takes to give up on a helper (30 s to start, 180 s to load, up to
 * 8 s of crash backoff), so its own message comes first.
 */
export const LOADING_LIMIT_MS = 240_000;

/**
 * One reader per app: the note being read, the engine, the session and the state the player UI
 * shows. Audio keeps going when the user switches tabs; only `stop` or closing the note's file ends it.
 */
export class ReadAloudController {
  readonly status!: Accessor<ReadStatus>;
  readonly path!: Accessor<string | null>;
  readonly units!: Accessor<SpokenUnit[]>;
  readonly index!: Accessor<number>;
  readonly end!: Accessor<number>;
  readonly rate!: Accessor<number>;
  readonly engineId!: Accessor<string>;
  readonly voiceId!: Accessor<string>;
  readonly voices!: Accessor<VoiceInfo[]>;
  readonly loadMessage!: Accessor<string | null>;
  /** A short state from the session, such as "Voice engine stopped; restarting". */
  readonly notice!: Accessor<string | null>;
  /** A link shown beside the notice, such as one to the settings that fix it. Cleared with the notice. */
  readonly noticeAction!: Accessor<{ label: string; run: () => void } | null>;
  private setNoticeAction!: (a: { label: string; run: () => void } | null) => void;
  /** True once this reading has played audio; waiting after that is "catching up". */
  readonly played!: Accessor<boolean>;
  /** Chunks retried or skipped by the runaway guard in this reading. */
  readonly guards!: Accessor<number>;
  private set!: {
    status: (s: ReadStatus) => void;
    path: (p: string | null) => void;
    units: (u: SpokenUnit[]) => void;
    index: (i: number) => void;
    end: (n: number) => void;
    rate: (r: number) => void;
    engineId: (id: string) => void;
    voiceId: (id: string) => void;
    voices: (v: VoiceInfo[]) => void;
    loadMessage: (m: string | null) => void;
    notice: (m: string | null) => void;
    played: (v: boolean) => void;
    guards: (n: number) => void;
  };

  private slot = new EngineSlot();
  private out: AudioOut | null = null;
  private session: Session | null = null;
  private engine: Engine | null = null;
  private text = '';
  /** Start of the selection or section being read, so edits keep the range. */
  private rangeEnd: number | null = null;
  private offs: (() => void)[] = [];
  private editTimer: ReturnType<typeof setTimeout> | undefined;
  private cps = DEFAULT_CPS;
  private startGen = 0;
  private warmTimer: ReturnType<typeof setTimeout> | undefined;
  private checks = 0;
  /** The "reads only Latin script" notice shows once per reading. */
  private scriptNoticeShown = false;
  /** How long the player may wait for an engine before it gives up and offers a retry. */
  loadingLimitMs = LOADING_LIMIT_MS;
  private loadingTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set while the player waits for a retry after giving up: the unit to start again from. */
  private retryAt: number | null = null;

  constructor(private app: App, private makeOut: () => AudioOut = () => new WebAudioOut()) {
    const s = readSettings(app);
    const [status, setStatus] = createSignal<ReadStatus>('idle');
    const [path, setPath] = createSignal<string | null>(null);
    const [units, setUnits] = createSignal<SpokenUnit[]>([], { equals: false });
    const [index, setIndex] = createSignal(-1);
    const [end, setEnd] = createSignal(0);
    const [rate, setRate] = createSignal(s.rate);
    const [engineId, setEngineId] = createSignal(s.engine);
    const [voiceId, setVoiceId] = createSignal(s.voices[s.engine] ?? '');
    const [voices, setVoices] = createSignal<VoiceInfo[]>([]);
    const [loadMessage, setLoadMessage] = createSignal<string | null>(null);
    const [notice, setNotice] = createSignal<string | null>(null);
    const [noticeAction, setNoticeAction] = createSignal<{ label: string; run: () => void } | null>(null);
    this.setNoticeAction = setNoticeAction;
    const [played, setPlayed] = createSignal(false);
    const [guards, setGuards] = createSignal(0);
    Object.assign(this, { status, path, units, index, end, rate, engineId, voiceId, voices, loadMessage, notice, noticeAction, played, guards });
    const setNoticeOnly = (m: string | null) => {
      setNotice(m);
      setNoticeAction(null);
    };
    this.set = { status: setStatus, path: setPath, units: setUnits, index: setIndex, end: setEnd, rate: setRate, engineId: setEngineId, voiceId: setVoiceId, voices: setVoices, loadMessage: setLoadMessage, notice: setNoticeOnly, played: setPlayed, guards: setGuards };
  }

  private setStatus(s: ReadStatus): void {
    this.set.status(s);
    clearTimeout(this.loadingTimer);
    if (s === 'starting' || s === 'loading') this.loadingTimer = setTimeout(() => this.giveUp('The voice engine did not respond.'), this.loadingLimitMs);
  }

  /**
   * Stops waiting for an engine that does not answer: the player stays at the sentence, paused, with
   * a short message, and play starts the engine afresh from there.
   */
  private giveUp(message: string, action?: { label: string; run: () => void }): void {
    this.startGen++;
    this.session?.stop();
    this.session = null;
    this.engine = null;
    this.retryAt = Math.max(0, this.index());
    void this.slot.abandon();
    this.set.loadMessage(null);
    // The player truncates long text, so the action comes before the reason.
    this.set.notice(action ? message : `Press play to try again. ${message}`);
    if (action) this.setNoticeAction(action);
    this.setStatus('paused');
  }

  /** The chosen lab engine needs a voice lab folder: say so with a link; play tries again once one is chosen. */
  private needLab(): void {
    this.giveUp('Choose the voice lab folder in settings.', { label: 'Settings', run: () => this.app.ui.openSettings('read-aloud') });
  }

  /** True when `id` is a lab engine and no lab folder is chosen, so no lab engine can run. */
  private async labMissing(id: string): Promise<boolean> {
    const info = infoOf(id);
    const lab = window.tesseraNative?.readAloud?.voiceLab;
    if ((info && (!isNeural(info) || info.runtime === 'renderer')) || !lab) return false;
    if (info?.downloadable) {
      // Without its files a folder would not help: fall back to the system voices instead.
      const list = await window.tesseraNative?.readAloud?.downloadable?.().catch(() => []);
      if (!list?.some((p) => p.engineId === id && p.complete)) return false;
    }
    const status = await lab().catch(() => null);
    return !!status && status.folders.length === 0;
  }

  /** The note text the units were prepared from. */
  sourceText(): string {
    return this.text;
  }

  /** True while a note is loaded in the player, playing or paused. */
  active(): boolean {
    return this.status() !== 'idle';
  }

  /** The unit being read, for highlight and scrolling. */
  currentUnit(): SpokenUnit | null {
    const i = this.index();
    return this.units()[i] ?? null;
  }

  /** Estimated seconds left at the current rate. */
  secondsLeft(): number {
    const units = this.units();
    let chars = 0;
    for (let i = Math.max(0, this.index()); i < this.end(); i++) chars += units[i]?.speech.length ?? 0;
    return chars / this.cps / this.rate();
  }

  private async readText(path: string): Promise<string> {
    const doc = openDocs(this.app)?.get(path);
    return doc ? doc.text() : this.app.vault.read(path);
  }

  /** Normalized once when the engine wants it, then cleaned of anything an engine might read aloud. */
  private speechOf = (u: SpokenUnit): string => {
    const s = readSettings(this.app);
    const info = infoOf(this.engineId());
    const on = s.normalize[this.engineId()] ?? info?.normalize ?? true;
    const text = speechText(u, on, info?.latinOnly);
    if (!text && info?.latinOnly && !this.scriptNoticeShown && speechText(u, on)) {
      this.scriptNoticeShown = true;
      this.app.ui.notice(`${info.name} reads only Latin script, so text in other scripts is skipped.`);
    }
    return text;
  };

  /** The chunk policy in effect for an engine: the developer override, else the engine's own. */
  chunkPolicy(id = this.engineId()): ChunkPolicy {
    const mode: ChunkMode | undefined = readSettings(this.app).chunking[id];
    return mode ? chunkPolicyFor(mode, id) : infoOf(id)?.chunking ?? { kind: 'sentence' };
  }

  chunkLabel(): ChunkMode {
    return chunkModeOf(this.chunkPolicy());
  }

  /** Loads the chosen engine ahead of reading (voice menu opened, engine picked), so play starts quickly. */
  preload(id = readSettings(this.app).engine || this.engineId()): void {
    void nativeEnginesKnown().then(() => {
      if (!visibleEngines().some((e) => e.info.id === id && e.info.output === 'pcm')) return;
      clearTimeout(this.warmTimer);
      if (!this.active()) this.scheduleRelease();
      void this.slot.acquire(id).catch(() => {});
    });
  }

  private scheduleRelease(): void {
    clearTimeout(this.warmTimer);
    this.warmTimer = setTimeout(() => {
      if (!this.active()) void this.slot.release();
    }, KEEP_WARM_MS);
  }

  async start(target: ReadTarget): Promise<void> {
    const gen = ++this.startGen;
    this.retryAt = null;
    this.teardownSession();
    clearTimeout(this.warmTimer);
    this.set.played(false);
    this.scriptNoticeShown = false;
    this.set.notice(null);
    this.set.guards(0);
    this.setStatus('starting');
    let text: string;
    try {
      text = await this.readText(target.path);
    } catch (err) {
      this.setStatus('idle');
      this.app.ui.notice(`Could not read the note: ${(err as Error).message}`, { kind: 'error' });
      return;
    }
    if (gen !== this.startGen) return;
    const settings = readSettings(this.app);
    let units = prepareNote(text, settings.prep);
    let first = 0;
    let end = units.length;
    this.rangeEnd = null;
    if (target.kind === 'offset') first = unitAt(units, target.offset);
    else if (target.kind === 'section') {
      const r = sectionRange(text, target.offset);
      if (r) {
        const inside = unitsInRange(units, r.from, r.to);
        if (inside.length) {
          first = inside[0].index;
          end = inside[inside.length - 1].index + 1;
          this.rangeEnd = r.to;
        }
      }
    } else if (target.kind === 'selection') {
      const inside = unitsInRange(units, target.from, target.to);
      if (inside.length === 1 && (target.from > inside[0].from || target.to < inside[0].to)) {
        // A selection inside one sentence reads just the selected words.
        const words = text.slice(target.from, target.to).replace(/\s+/g, ' ').trim();
        units = [{ ...inside[0], index: 0, from: target.from, to: target.to, display: words, speech: words, pauseAfter: 0 }];
        first = 0;
        end = 1;
      } else if (inside.length) {
        first = inside[0].index;
        end = inside[inside.length - 1].index + 1;
      }
      this.rangeEnd = target.to;
    }
    if (!units.length || first >= end) {
      this.setStatus('idle');
      this.app.ui.notice('There is nothing to read here.');
      return;
    }
    this.text = text;
    batch(() => {
      this.set.path(target.path);
      this.set.units(units);
      this.set.end(end);
      this.set.index(first);
    });
    this.watch(target.path);
    await this.begin(first, gen);
  }

  /** Loads the chosen engine (falling back to the system voices) and starts a session at `unit`. */
  private async begin(unit: number, gen = this.startGen): Promise<void> {
    const settings = readSettings(this.app);
    let id = settings.engine || this.engineId();
    await nativeEnginesKnown();
    if (gen !== this.startGen) return;
    if (!engineChosen(this.app)) {
      const fastest = trialDefaultEngine();
      if (fastest) id = writeSettings(this.app, { engine: fastest }).engine;
    }
    const usable = visibleEngines();
    if (!usable.some((e) => e.info.id === id) && (await this.labMissing(id))) {
      if (gen === this.startGen) this.needLab();
      return;
    }
    if (!usable.some((e) => e.info.id === id)) {
      const fallback = usable.find((e) => e.info.id === 'system') ?? usable[0];
      if (!fallback) {
        this.stop();
        this.app.ui.notice('No speech engine is available here. This browser has no on-device voices.', { kind: 'error' });
        return;
      }
      if (id !== fallback.info.id) this.app.ui.notice(`${infoOf(id)?.name ?? id} is not available, so the system voices read instead.`);
      id = fallback.info.id;
    }
    this.set.engineId(id);
    this.setStatus('loading');
    let engine: Engine;
    try {
      engine = await this.slot.acquire(id, (p) => this.set.loadMessage(p.message ?? null));
    } catch (err) {
      if (gen !== this.startGen) return;
      // Another load (settings preloading a newer choice) replaced this one: start with the engine now chosen.
      if ((err as Error).name === 'SupersededError') return this.begin(unit, gen);
      if (err instanceof EngineLoadError && err.code === 'no-lab') return this.needLab();
      if (err instanceof EngineLoadError) {
        // Starting it again only crashes it again: no retry prompt.
        this.stop();
        this.app.ui.notice(`${infoOf(id)?.name ?? id} keeps stopping. Choose another engine or restart the app.`, { kind: 'error' });
        return;
      }
      this.giveUp(`Could not start ${infoOf(id)?.name ?? id}: ${(err as Error).message.replace(/\.?$/, '.')}`);
      return;
    } finally {
      if (gen === this.startGen) this.set.loadMessage(null);
    }
    if (gen !== this.startGen) return;
    this.engine = engine;
    const voices = await engine.voices().catch(() => [] as VoiceInfo[]);
    if (gen !== this.startGen) return;
    this.set.voices(voices);
    const saved = readSettings(this.app).voices[id];
    const voice = voices.find((v) => v.id === saved)?.id ?? voices[0]?.id ?? '';
    this.set.voiceId(voice);
    this.openSession(unit);
  }

  private openSession(unit: number): void {
    const engine = this.engine!;
    const settings = readSettings(this.app);
    const events = {
      unit: (i: number) => this.set.index(i),
      status: (s: 'loading' | 'playing' | 'paused') => {
        if (s === 'playing') this.set.played(true);
        this.setStatus(s);
        this.updateMediaSession();
      },
      notice: (m: string | null) => this.set.notice(m),
      guard: () => this.set.guards(this.guards() + 1),
      ended: () => this.stop(),
      error: (err: Error) => {
        this.app.ui.notice(`Reading stopped: ${err.message}`, { kind: 'error' });
        this.stop();
      },
    };
    const native = window.tesseraNative?.readAloud;
    const checking = settings.recognitionCheck && engine.info.id.startsWith('lab-') && native?.check;
    const check = checking ? recognitionCheck(async (samples, sr) => (await native.check!(`check-${++this.checks}`, samples, sr)).text) : SUSPECT_PRONE.has(engine.info.id) ? durationCheck : undefined;
    const opts = { units: this.units(), end: this.end(), voice: this.voiceId(), rate: this.rate(), volume: settings.volume, speechOf: this.speechOf, policy: this.chunkPolicy(engine.info.id), check, events };
    if (engine.kind === 'pcm') {
      this.out ??= this.makeOut();
      this.session = new PcmSession(engine, this.out, opts);
    } else {
      this.session = new SpeakerSession(engine, opts);
    }
    this.installMediaSession();
    this.session.start(unit);
  }

  private teardownSession(): void {
    this.session?.stop();
    this.session = null;
    clearTimeout(this.editTimer);
    for (const off of this.offs.splice(0)) off();
  }

  pause(): void {
    this.session?.pause();
  }

  resume(): void {
    if (this.status() !== 'paused') return;
    if (this.retryAt !== null) {
      const at = this.retryAt;
      this.retryAt = null;
      this.set.notice(null);
      void this.begin(at, ++this.startGen);
      return;
    }
    this.session?.resume();
  }

  toggle(): void {
    if (this.status() === 'paused') this.resume();
    else if (this.active()) this.pause();
  }

  stop(): void {
    this.startGen++;
    this.retryAt = null;
    this.teardownSession();
    this.measureCps();
    batch(() => {
      this.setStatus('idle');
      this.set.path(null);
      this.set.units([]);
      this.set.index(-1);
      this.set.end(0);
    });
    this.clearMediaSession();
    this.out?.close();
    this.out = null;
    this.set.notice(null);
    // Keep the engine loaded for a while, then free its memory.
    if (this.slot.loadedId) this.scheduleRelease();
  }

  /** Releases the engine's memory. The next start loads it again. */
  async dispose(): Promise<void> {
    this.stop();
    clearTimeout(this.warmTimer);
    await this.slot.release();
  }

  seek(unit: number): void {
    if (!this.session) return;
    const u = Math.max(0, Math.min(unit, this.end() - 1));
    this.set.index(u);
    this.session.seek(u);
  }

  next(): void {
    this.seek(this.index() + 1);
  }

  previous(): void {
    this.seek(this.index() - 1);
  }

  setRate(rate: number): void {
    const r = clampRate(rate);
    this.set.rate(r);
    writeSettings(this.app, { rate: r });
    this.session?.setRate(r);
  }

  setVolume(volume: number): void {
    writeSettings(this.app, { volume });
    this.session?.setVolume(volume);
  }

  /** Switching engine or voice mid-note restarts the current sentence with the new one. */
  async setEngine(id: string): Promise<void> {
    writeSettings(this.app, { engine: id });
    this.set.engineId(id);
    if (!this.active()) return;
    const at = Math.max(0, this.index());
    const paused = this.status() === 'paused';
    // A newer choice wins: the load of the engine left behind ends without a notice.
    const gen = ++this.startGen;
    this.retryAt = null;
    this.set.notice(null);
    this.measureCps();
    this.session?.stop();
    this.session = null;
    await this.begin(at, gen);
    if (paused && gen === this.startGen) this.pauseSession();
  }

  private pauseSession(): void {
    this.session?.pause();
  }

  setVoice(id: string): void {
    const s = readSettings(this.app);
    writeSettings(this.app, { voices: { ...s.voices, [this.engineId()]: id } });
    this.set.voiceId(id);
    if (!this.session || !this.engine) return;
    const at = Math.max(0, this.index());
    const paused = this.status() === 'paused';
    this.session.stop();
    this.openSession(at);
    if (paused) this.session?.pause();
  }

  private measureCps(): void {
    const c = this.session?.charsPerSecond();
    if (c && c > 4 && c < 40) this.cps = c;
  }

  /** Re-reads the note after an edit and keeps the reading position (see player/reanchor.ts). */
  private watch(path: string): void {
    const schedule = () => {
      clearTimeout(this.editTimer);
      this.editTimer = setTimeout(() => void this.reanchor(path), EDIT_DEBOUNCE_MS);
    };
    this.offs.push(this.app.vault.on('modify', (e) => e.path === path && schedule()));
    const doc = openDocs(this.app)?.get(path);
    if (doc) {
      doc.listeners.add(schedule);
      this.offs.push(() => doc.listeners.delete(schedule));
    }
    this.offs.push(
      this.app.vault.on('delete', (e) => {
        if (e.path === path) this.stop();
      }),
      this.app.vault.on('rename', (e, old) => {
        if (old === path) this.set.path(e.path);
      }),
    );
  }

  private async reanchor(path: string): Promise<void> {
    if (this.path() !== path || !this.session) return;
    let text: string;
    try {
      text = await this.readText(path);
    } catch {
      return;
    }
    if (text === this.text || this.path() !== path || !this.session) return;
    const oldUnits = this.units();
    const oldText = this.text;
    const units = prepareNote(text, readSettings(this.app).prep);
    const mapping = mapUnits(oldUnits, units, oldText, text);
    const cur = Math.max(0, this.index());
    const next = nextAfter(oldUnits, units, mapping, Math.min(cur, oldUnits.length - 1));
    let end = units.length;
    if (this.rangeEnd != null) {
      const mappedEnd = mapping.region && this.rangeEnd > mapping.region.from ? this.rangeEnd + (mapping.region.toNew - mapping.region.toOld) : this.rangeEnd;
      this.rangeEnd = mappedEnd;
      end = Math.max(next, unitsInRange(units, 0, mappedEnd).length);
    }
    this.text = text;
    const mapped = mapping.map[cur] ?? -1;
    batch(() => {
      this.set.units(units);
      this.set.end(end);
      this.set.index(mapped >= 0 ? mapped : Math.max(0, next - 1));
    });
    this.session.retarget(units, end, mapping.map, next);
  }

  noteTitle(): string {
    const p = this.path();
    return p ? this.app.titles?.get()?.displayTitle(p) ?? stem(p) : '';
  }

  private installMediaSession(): void {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms) return;
    const set = (action: MediaSessionAction, fn: (() => void) | null) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // Not every browser knows every action.
      }
    };
    set('play', () => this.resume());
    set('pause', () => this.pause());
    set('stop', () => this.stop());
    set('previoustrack', () => this.previous());
    set('nexttrack', () => this.next());
    set('seekbackward', () => this.previous());
    set('seekforward', () => this.next());
    this.updateMediaSession();
  }

  private updateMediaSession(): void {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms) return;
    try {
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({ title: this.noteTitle(), artist: 'Tessera', album: infoOf(this.engineId())?.name ?? '' });
      }
      ms.playbackState = this.status() === 'paused' ? 'paused' : this.status() === 'idle' ? 'none' : 'playing';
    } catch {
      // Media Session is optional.
    }
  }

  private clearMediaSession(): void {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms) return;
    for (const a of ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward'] as MediaSessionAction[]) {
      try {
        ms.setActionHandler(a, null);
      } catch {
        // Ignore unknown actions.
      }
    }
    ms.metadata = null;
    ms.playbackState = 'none';
  }
}
