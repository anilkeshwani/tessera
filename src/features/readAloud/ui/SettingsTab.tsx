import { createResource, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import type { App } from '@/core/app';
import type { NativeDownloadable, NativeReadAloudFiles, NativeVoiceLabStatus } from '@/platform/tesseraNative';
import { Button, Select, SettingHeading, SettingRow, Slider, Toggle } from '@/ui/primitives';
import { DOWNLOADABLE_CATALOG } from '../engines/downloadable';
import { engineEntries, refreshNativeEngines, trialDefaultEngine, visibleEngines } from '../engines/registry';
import { engineStanding, HEAVY_MEMORY_MB, HEAVY_REAL_TIME, isNeural, rankSpeed, shortfall, type EngineBudget, type EngineInfo } from '../engines/types';
import { VOICE_LAB_CATALOG } from '../engines/voiceLabCatalog';
import type { ReadAloudRuntime } from '../runtime';

/** The same name as in the feature's index, which this lazy chunk must not import. */
const MEASURED_EVENT = 'tessera:read-aloud-measured';
import { engineChosen, RATE_STEPS, readSettings, writeSettings, type ReadAloudSettings } from '../settings';
import { CHUNK_MODES, chunkModeOf, type ChunkMode } from '../text/chunkModes';
import type { PrepOptions, TableMode } from '../text/types';
import { formatRate } from './format';
import { loadRatings } from './trial';

/** The engine's speed phrase plus the playback speed it keeps up with, when measured. */
function speedHint(info: EngineInfo): string {
  if (info.keepsUpTo === undefined) return info.speed ?? '';
  const keeps = info.keepsUpTo >= 3 ? 'keeps up at any speed' : `keeps up to ${formatRate(info.keepsUpTo)}`;
  return info.speed ? `${info.speed}, ${keeps}` : keeps;
}

const times = (n: number) => `${n >= 10 ? Math.round(n) : n.toFixed(1)}x`;

/**
 * The measured budget as one line: speed alone and beside a load, memory and first audio. Only a
 * measurement on this Mac starts from an idle machine; a lab's own figures say where they were taken.
 */
export function budgetText(b: EngineBudget | undefined, onThisMac = true, source = 'lab figures'): string {
  if (!b) return 'Not measured under load yet';
  const memory = b.memoryMb >= 1000 ? `${(b.memoryMb / 1024).toFixed(1)} GB` : `${Math.round(b.memoryMb)} MB`;
  const speeds = onThisMac
    ? `${times(b.realTimeFactor)} real time idle, ${times(b.loadedRealTimeFactor)} under load`
    : `${times(b.realTimeFactor)} real time, ${times(b.loadedRealTimeFactor)} beside a load (${source})`;
  return `${speeds} · ${memory} · first audio ${Math.round(b.firstAudioMs)} ms`;
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** The pinned revision in a repository URL (`.../tree/<revision>`), shortened as Git does. */
const revisionOf = (url: string) => /\/tree\/([0-9a-f]{7,64})$/.exec(url)?.[1].slice(0, 12) ?? '';

type RuntimePartInfo = NonNullable<NativeDownloadable['runtimeParts']>[number];

/** What the runtime costs now and later: the download, the space on disk and what other engines reuse. */
export function runtimeNote(parts: RuntimePartInfo[]): string {
  const missing = parts.filter((p) => !p.installed);
  const disk = formatBytes(parts.reduce((n, p) => n + p.unpackedBytes, 0));
  const made = `Python and ${parts.length - 1} ${parts.length === 2 ? 'package' : 'packages'}`;
  if (!missing.length) return `Its runtime (${made}, ${disk} on disk) is already installed.`;
  const download = formatBytes(missing.reduce((n, p) => n + p.bytes, 0));
  const reused = parts.length - missing.length;
  const shared = missing.filter((p) => p.shared).length;
  return [
    `It also needs a runtime: ${made}, ${download} to download and ${disk} on disk in all.`,
    reused ? `Already installed and not fetched again: ${reused} of its ${parts.length} parts.` : '',
    shared ? `This is a one-time download: other engines reuse ${shared === missing.length ? 'every part' : `${shared} of the ${missing.length} parts`} fetched now.` : '',
  ].filter(Boolean).join(' ');
}

/**
 * Asks before any download, naming what is fetched, its size, where it comes from and the license:
 * every file of a catalog engine, or each repository and revision of a downloadable engine.
 */
export function confirmDownload(app: App, info: EngineInfo, pack?: NativeDownloadable): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v: boolean) => {
      if (answered) return;
      answered = true;
      resolve(v);
    };
    const total = pack ? pack.totalBytes : info.files.reduce((n, f) => n + f.bytes, 0);
    const parts = pack?.runtimeParts ?? [];
    const modelBytes = pack?.modelBytes ?? total;
    const h = app.ui.modal({
      title: `Download ${info.name}?`,
      class: 'ra-download-dialog',
      content: (close) => {
        onCleanup(() => answer(false));
        return (
          <div class="ra-download">
            <p>
              {info.name} needs {formatBytes(modelBytes)} of model files. They are stored in the app's data folder, outside your vault, and can be deleted here at any time. Speech is made on this device; no text leaves it.
            </p>
            <Show when={pack}>
              <p>Each file is checked against a recorded SHA-256 checksum before it is used.</p>
              <table class="ra-files">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Revision</th>
                    <th>Files</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={pack!.sources}>
                    {(src) => (
                      <tr>
                        <td title={src.url}>{hostOf(src.url)}/{src.name}</td>
                        <td title={src.url}>{revisionOf(src.url)}</td>
                        <td>{src.files}</td>
                        <td>{formatBytes(src.bytes)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
            <Show when={parts.length}>
              <p class="ra-runtime-note">
                {runtimeNote(parts)} Each archive is checked against a recorded SHA-256 checksum and then unpacked; nothing in it is run to install it. The engine runs in a sandbox with no network access.
              </p>
              <div class="ra-runtime-parts">
                <table class="ra-files">
                  <thead>
                    <tr>
                      <th>Runtime part</th>
                      <th>Size</th>
                      <th>License</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={parts}>
                      {(part) => (
                        <tr>
                          <td>{part.name} {part.version}</td>
                          <td>{part.installed ? 'Installed' : formatBytes(part.bytes)}</td>
                          <td>{part.license}</td>
                          <td title={part.url}>{hostOf(part.url)}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
              <For each={pack!.notices ?? []}>{(note) => <p class="ra-license">{note}</p>}</For>
            </Show>
            <table class="ra-files" hidden={!!pack}>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Size</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                <For each={info.files}>
                  {(f) => (
                    <tr>
                      <td>{f.name}</td>
                      <td>{formatBytes(f.bytes)}</td>
                      <td title={f.url}>{hostOf(f.url)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <p class="ra-license">
              License: {info.license.id}. {info.license.summary}
              <Show when={info.license.url}> {info.license.url}</Show>
            </p>
            <div class="ra-rate-actions">
              <Button type="button" onClick={() => { answer(false); close(); }}>
                Cancel
              </Button>
              <Button type="button" variant="primary" onClick={() => { answer(true); close(); }}>
                Download {formatBytes(total)}
              </Button>
            </div>
          </div>
        );
      },
    });
    void h;
  });
}

/** A downloadable engine's state in a few words: installed, available with its size, or why it cannot run here. */
export function downloadableState(pack: NativeDownloadable): string {
  if (!pack.supported) return pack.reason ?? 'Not for this Mac';
  if (pack.complete) return [`Installed · ${formatBytes(pack.totalBytes)}`, ...(pack.runtime || !pack.reason ? [] : [pack.reason])].join(' · ');
  if (!pack.runtime) return pack.reason ?? 'Cannot run here';
  return `Available · ${formatBytes(pack.totalBytes)} download`;
}

function EngineRow(props: { app: App; info: EngineInfo; budget?: EngineBudget; measuredHere?: boolean; selected: boolean; chosen?: () => string | undefined; onSelect: () => void; pack?: NativeDownloadable; onChanged?: (removed?: boolean) => Promise<void> }) {
  const native = window.tesseraNative?.readAloud;
  const needsFiles = props.info.files.length > 0 || !!props.info.downloadable;
  const [listed, { refetch: refetchFiles }] = createResource(async (): Promise<NativeReadAloudFiles | null> => (props.info.files.length > 0 && native ? native.files(props.info.id) : null));
  const files = () => props.pack ?? listed();
  const refetch = async (removed = false) => {
    if (props.info.downloadable) await props.onChanged?.(removed);
    else await refetchFiles();
  };
  const [progress, setProgress] = createSignal<number | null>(null);
  const total = () => props.pack?.totalBytes ?? props.info.files.reduce((n, f) => n + f.bytes, 0);
  const size = () => (needsFiles ? formatBytes(total()) : 'Built in');
  const ready = () => !needsFiles || (!!files()?.complete && !props.pack?.reason);
  /** Bytes on disk of an engine that is not complete: verified files and stopped downloads. */
  const left = () => (files()?.presentBytes ?? 0) + (props.pack?.partialBytes ?? 0);
  const canDownload = () => !props.info.downloadable || (!!props.pack && !props.pack.reason);

  /** First use: one dialog, the download, then the engine is the chosen one and reads from the next sentence on. */
  const download = async () => {
    if (!native || !(await confirmDownload(props.app, props.info, props.pack))) return false;
    const before = props.chosen?.();
    const installed = await run();
    // An engine the user chose while the download ran stays chosen.
    if (installed && props.info.downloadable && props.chosen?.() === before) props.onSelect();
    return installed;
  };
  /** Starts the download, or joins the one already running, and follows it to its end. True when it finished. */
  const run = async (join = false): Promise<boolean> => {
    if (!native) return false;
    let done = false;
    const off = native.onProgress((p) => {
      if (p.engineId === props.info.id) setProgress(p.overallTotal ? p.overallReceived / p.overallTotal : null);
    });
    setProgress(0);
    try {
      await native.download(props.info.id, join);
      done = true;
      if (!join) props.app.ui.notice(`${props.info.name} is ready.`);
    } catch (err) {
      props.app.ui.notice(`The download of ${props.info.name} stopped: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      off();
      // The list must show the engine as installed before it can be chosen.
      await refetch().catch(() => {});
      setProgress(null);
    }
    return done && !join;
  };
  /** A downloadable engine that could run here can be picked before it is installed: picking it asks to download. */
  const firstUse = () => !!props.info.downloadable && !ready() && canDownload() && progress() === null;
  const pick = (e: MouseEvent) => {
    if (ready()) return;
    // Cancelling the click keeps the group's checked radio where it was until the files are there.
    e.preventDefault();
    void download();
  };
  // Settings were reopened while a download ran: show its progress and Cancel again.
  if (untrack(() => props.pack?.downloading)) void run(true);
  const remove = async () => {
    if (!native) return;
    const ok = await props.app.ui.confirm({ title: `Delete ${props.info.name}'s files?`, message: files()?.complete ? `This frees ${size()}. You can download them again later.` : 'This deletes what was downloaded so far.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await native.removeFiles(props.info.id);
    } catch (err) {
      props.app.ui.notice(`Could not remove ${props.info.name}: ${(err as Error).message}`, { kind: 'error' });
    }
    void refetch(true);
  };

  return (
    <div class="ra-engine" classList={{ 'is-selected': props.selected }} data-engine={props.info.id}>
      <label class="ra-engine-pick">
        <input type="radio" name="ra-engine" checked={props.selected} disabled={!ready() && !firstUse()} onClick={pick} onChange={() => props.onSelect()} />
        <span class="ra-engine-name">
          {props.info.name}
          <Show when={props.info.trialOnly}> <span class="sg-badge">Trial only</span></Show>
          <Show when={props.info.recommended}> <span class="sg-badge">Recommended</span></Show>
        </span>
      </label>
      <div class="ra-engine-meta">
        <span>{props.info.description}</span>
        <Show when={props.pack}>{(pack) => <span class="ra-engine-figures ra-engine-state">{downloadableState(pack())}</span>}</Show>
        <span class="ra-engine-figures">
          {isNeural(props.info) ? [props.info.maker, props.info.runtimeName].filter(Boolean).join(' · ') : size()} · {props.info.license.id}
        </span>
        <Show when={isNeural(props.info)}>
          <span class="ra-engine-figures ra-engine-budget" title={props.budget?.measuredOn}>
            {props.budget && engineStanding(props.info, props.budget) === 'steady' ? 'Steady · ' : ''}
            {budgetText(props.budget, props.measuredHere, props.info.runtime === 'renderer' ? 'reference Mac' : undefined)}
            {shortfall(props.info, props.budget) ? ` · ${shortfall(props.info, props.budget)}` : ''}
          </span>
        </Show>
      </div>
      <div class="ra-engine-actions">
        <Show when={needsFiles && native}>
          <Show
            when={progress() === null}
            fallback={
              <span class="ra-engine-progress">
                {progress() == null ? '' : `${Math.round((progress() ?? 0) * 100)}% of ${size()}`}
                <Button type="button" onClick={() => void native!.cancelDownload(props.info.id)}>
                  Cancel
                </Button>
              </span>
            }
          >
            <Show when={!files()?.complete && canDownload()}>
              <Button type="button" onClick={() => void download()}>{left() ? 'Resume download' : 'Download'}</Button>
            </Show>
            <Show when={files()?.complete || (props.pack && left() > 0)}>
              <Button type="button" variant="ghost" onClick={() => void remove()}>
                {props.info.downloadable ? 'Remove' : 'Delete files'}
              </Button>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** Settings > Read aloud. */
export default function SettingsTab(props: { app: App; load: () => Promise<ReadAloudRuntime>; developerOptions: boolean }) {
  const app = props.app;
  const [s, setS] = createSignal<ReadAloudSettings>(readSettings(app));
  const save = (patch: Partial<ReadAloudSettings>) => setS(writeSettings(app, patch));
  const prep = (patch: Partial<PrepOptions>) => save({ prep: { ...s().prep, ...patch } });
  const [engines, { refetch: refreshEngines }] = createResource(async () => {
    await refreshNativeEngines();
    // A user who never picked an engine starts the trial with its fastest steady one.
    const fastest = engineChosen(app) ? undefined : trialDefaultEngine();
    if (fastest) save({ engine: fastest });
    return visibleEngines();
  });
  const hiddenDesktop = () => engineEntries().some((e) => !e.available() && e.info.runtime !== 'renderer');
  const [runtime] = createResource(() => props.load());
  const ctl = () => runtime()?.ctl;
  const native = window.tesseraNative?.readAloud;
  const [lab, { mutate: setLab, refetch: refreshLab }] = createResource(!!native?.voiceLab, async () => {
    try {
      return await native?.voiceLab?.();
    } catch (err) {
      app.ui.notice(`Could not check the voice lab folder. ${String(err)}`, { kind: 'error' });
    }
  });
  /** The downloadable engines by id; empty when none can run on this Mac. */
  const [packs, { refetch: refreshPacks }] = createResource(!!native?.downloadable, async () => {
    const list = await native!.downloadable!().catch(() => []);
    return new Map(list.map((p) => [p.engineId, p]));
  });
  const downloadable = () => DOWNLOADABLE_CATALOG.filter((i) => packs()?.has(i.id)).sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended));
  const packsChanged = async () => {
    await refreshPacks();
    await refreshEngines();
  };
  const [changingFolder, setChangingFolder] = createSignal(false);
  const changeFolder = async (change: () => Promise<NativeVoiceLabStatus>) => {
    setChangingFolder(true);
    try {
      setLab(await change());
      await packsChanged();
    } catch (err) {
      app.ui.notice(`Could not change the voice lab folder. ${String(err)}`, { kind: 'error' });
    } finally {
      setChangingFolder(false);
    }
  };
  const [voices] = createResource(
    () => [engines(), s().engine] as const,
    async ([entries, id]) => {
      const entry = entries?.find((e) => e.info.id === id);
      if (!entry) return [];
      if (entry.info.id === 'system' || entry.info.voices.length === 0) {
        const engine = await entry.create();
        return engine.voices();
      }
      return entry.info.voices;
    },
  );
  /** The budget measured on this Mac, else the catalog's or the lab's. */
  const budgetOf = (info: EngineInfo) => lab()?.measured[info.id] ?? info.budget;
  const measuredHere = (info: EngineInfo) => !!lab()?.measured[info.id];
  const isExperimental = (info: EngineInfo) => !!info.voiceLab && engineStanding(info, budgetOf(info)) === 'heavy';
  const builtIn = () => (engines() ?? []).map((e) => e.info).filter((i) => !isNeural(i));
  /** Light lab engines: the steady ones first, each group fastest first. */
  const light = () =>
    (engines() ?? [])
      .map((e) => e.info)
      .filter((i) => i.voiceLab && !isExperimental(i))
      .sort((a, b) => Number(engineStanding(b, budgetOf(b)) === 'steady') - Number(engineStanding(a, budgetOf(a)) === 'steady') || rankSpeed(b, budgetOf(b)) - rankSpeed(a, budgetOf(a)));
  const experimental = () => (engines() ?? []).map((e) => e.info).filter(isExperimental);
  const row = (info: EngineInfo) => <EngineRow app={app} info={info} budget={budgetOf(info)} measuredHere={measuredHere(info)} selected={s().engine === info.id} chosen={() => s().engine} onSelect={() => void pickEngine(info.id)} pack={packs()?.get(info.id)} onChanged={async (removed) => {
    // A loaded engine whose files were removed is released: its next start would find nothing to read.
    if (removed && ctl()?.engineId() === info.id) await ctl()?.dispose();
    await packsChanged();
  }} />;
  const labInfos = () => [...VOICE_LAB_CATALOG, ...(lab()?.infos ?? [])];
  const [measuring, setMeasuring] = createSignal(false);
  // The command returns at once; the feature says when the figures are in.
  const measured = () => {
    setMeasuring(false);
    void refreshLab();
  };
  window.addEventListener(MEASURED_EVENT, measured);
  onCleanup(() => window.removeEventListener(MEASURED_EVENT, measured));
  const measure = () => {
    setMeasuring(true);
    void app.commands.execute('read-aloud:measure-engines');
  };
  const currentInfo = () => engines()?.find((e) => e.info.id === s().engine)?.info;
  const normalizeOn = () => s().normalize[s().engine] ?? currentInfo()?.normalize ?? true;
  const ratingCount = () => loadRatings().length;

  const pickEngine = async (id: string) => {
    save({ engine: id });
    const { ctl: controller } = await props.load();
    if (s().engine !== id) return;
    void controller.setEngine(id);
    controller.preload(id);
  };
  const pickChunks = (id: string, mode: ChunkMode | '') => {
    const chunking = { ...s().chunking };
    if (mode) chunking[id] = mode;
    else delete chunking[id];
    save({ chunking });
  };
  const pickVoice = (id: string) => {
    save({ voices: { ...s().voices, [s().engine]: id } });
    if (ctl()?.active() && ctl()?.engineId() === s().engine) ctl()?.setVoice(id);
  };

  return (
    <div class="settings-tab ra-settings">
      <SettingHeading>Engine</SettingHeading>
      <div class="ra-engines" role="radiogroup" aria-label="Speech engine">
        <For each={builtIn()}>{row}</For>
        <Show when={downloadable().length}>
          <p class="ra-engine-group">Neural voices</p>
          <p class="setting-row-desc">Each engine is downloaded only after you agree in a dialog that names its sources, revisions and size, and is stored in the app's data folder. Phonon runs inside the app. An engine that needs a Python runtime downloads that too, once, and engines share what they can.</p>
          <For each={downloadable()}>{row}</For>
        </Show>
        <Show when={light().length}>
          <p class="ra-engine-group">Light engines</p>
          <For each={light()}>{row}</For>
        </Show>
        <Show when={experimental().length}>
          {/* Collapsed unless the chosen engine is inside, so the choice stays visible. */}
          <details class="ra-experimental" open={untrack(() => experimental().some((i) => i.id === s().engine))}>
            <summary>
              Experimental, may stutter ({experimental().length})
              <Show when={experimental().some((i) => i.id === s().engine)}> · selected</Show>
            </summary>
            <p class="setting-row-desc">{`Large models, engines measured below ${HEAVY_REAL_TIME}x real time beside a background load or above ${HEAVY_MEMORY_MB / 1024} GB of memory, and engines not measured yet. They can fall behind when the Mac is busy.`}</p>
            <For each={experimental()}>{row}</For>
          </details>
        </Show>
      </div>
      <Show when={!window.tesseraNative && hiddenDesktop()}>
        <p class="setting-row-desc">More engines are available in the desktop app.</p>
      </Show>
      <Show when={native?.voiceLab}>
        <section aria-label="Voice lab trial">
          <SettingHeading>Voice lab trial</SettingHeading>
          <p class="setting-row-desc">This trial uses the Python environment and model files in a voice lab folder on this Mac, with no downloads or text sent off the device.</p>
          <For each={lab()?.labs ?? []}>
            {(l) => (
              <>
                <SettingRow name={l.manifest ? 'Voice lab folder (engines.json)' : 'Voice lab folder'} description={<span class="ra-lab-path">{l.folder}</span>}>
                  <Show when={native?.clearVoiceLab}>
                    <Button variant="ghost" disabled={changingFolder()} onClick={() => void changeFolder(() => native!.clearVoiceLab!(l.folder))}>Forget folder</Button>
                  </Show>
                </SettingRow>
                <Show when={l.problems.length}>
                  <ul class="ra-lab-warnings">
                    <For each={l.problems}>{(problem) => <li>{problem}</li>}</For>
                  </ul>
                </Show>
              </>
            )}
          </For>
          <SettingRow
            name={lab()?.labs.length ? 'Another voice lab folder' : 'Voice lab folder'}
            description={<span class="ra-lab-path">{lab.loading ? 'Checking folders…' : lab()?.labs.length ? 'Each folder runs its engines in its own sandbox.' : 'No folder chosen'}</span>}
          >
            <div class="ra-lab-actions">
              <Show when={native?.chooseVoiceLab}>
                <Button disabled={lab.loading || changingFolder()} onClick={() => void changeFolder(() => native!.chooseVoiceLab!())}>{lab()?.labs.length ? 'Add folder' : 'Choose folder'}</Button>
              </Show>
            </div>
          </SettingRow>
          <Show when={native?.measureEngines && lab()?.labs.length}>
            <SettingRow name="Measure engines on this Mac" description="Reads a fixed passage with each available lab engine, idle and beside a background load the app makes, and keeps the figures for the engine list. Takes about a minute per engine; reading stops while it runs.">
              <Button disabled={measuring()} onClick={measure}>{measuring() ? 'Measuring…' : 'Measure'}</Button>
            </SettingRow>
          </Show>
          <Show when={props.developerOptions && native?.check}>
            <SettingRow name="Recognition check" description="Transcribes each chunk with the lab's Whisper before it plays and synthesizes it again when the words do not match. Uses about 1.5 GB more memory and slows synthesis.">
              <Toggle
                label="Recognition check"
                value={s().recognitionCheck}
                onChange={(v) => {
                  save({ recognitionCheck: v });
                  if (!v) void native?.stopCheck?.();
                }}
              />
            </SettingRow>
          </Show>
          <div class="ra-engines">
            <For each={labInfos()}>
              {(info) => {
                const status = () => lab()?.engines[info.id];
                const defaultMode = CHUNK_MODES.find((mode) => mode.value === chunkModeOf(info.chunking))!.label.toLowerCase();
                return (
                  <div class="ra-engine ra-lab-engine" data-engine={info.id}>
                    <div class="ra-engine-meta">
                      <div class="ra-engine-pick">
                        {info.name}
                        <Show when={info.trialOnly}><span class="sg-badge">Trial only</span></Show>
                      </div>
                      <span>{[info.maker, info.runtimeName].filter(Boolean).join(' · ')}{info.speed ? ` · ${speedHint(info)}` : ''}</span>
                      <span class="ra-engine-figures" title={budgetOf(info)?.measuredOn}>
                        {budgetText(budgetOf(info), measuredHere(info) || !budgetOf(info))}
                        {{ steady: budgetOf(info) ? ' · steady' : '', light: shortfall(info, budgetOf(info)) ? ` · ${shortfall(info, budgetOf(info))}` : '', heavy: ' · experimental' }[engineStanding(info, budgetOf(info))]}
                      </span>
                      <span class="ra-engine-figures">
                        <Show when={status()}>{(engine) => <>{formatBytes(engine().bytes)} on disk · </>}</Show>
                        {info.license.id}
                      </span>
                      <span>{info.license.summary}</span>
                      <Show when={status()?.available === false && status()?.problem}>
                        <span class="ra-lab-problem">{status()?.problem}</span>
                      </Show>
                    </div>
                    <Show when={props.developerOptions}>
                      <label class="ra-lab-chunks">
                        Chunks
                        <Select<ChunkMode | ''>
                          aria-label={`Chunks for ${info.name}`}
                          value={s().chunking[info.id] ?? ''}
                          options={[{ value: '', label: `Engine default (${defaultMode})` }, ...CHUNK_MODES]}
                          onChange={(mode) => pickChunks(info.id, mode)}
                        />
                      </label>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </section>
      </Show>
      <SettingRow name="Voice" description="Switching voice while reading restarts the current sentence with the new voice.">
        <Select
          aria-label="Voice"
          value={s().voices[s().engine] ?? voices()?.[0]?.id ?? ''}
          options={(voices() ?? []).map((v) => ({ value: v.id, label: v.description ? `${v.name} (${v.description})` : v.name }))}
          onChange={pickVoice}
        />
      </SettingRow>
      <SettingRow name="Speed" description="Faster speeds keep the voice's pitch.">
        <Select aria-label="Speed" value={String(s().rate)} options={RATE_STEPS.map((r) => ({ value: String(r), label: `${r}×` }))} onChange={(v) => { save({ rate: Number(v) }); ctl()?.setRate(Number(v)); }} />
      </SettingRow>
      <SettingRow name="Volume" description="Relative to the system volume.">
        <Slider
          aria-label="Volume"
          min={0}
          max={100}
          step={5}
          value={Math.round(s().volume * 100)}
          format={(v) => `${v}%`}
          onInput={(v) => {
            save({ volume: v / 100 });
            ctl()?.setVolume(v / 100);
          }}
          onChange={(v) => save({ volume: v / 100 })}
        />
      </SettingRow>
      <SettingRow name="Expand numbers and abbreviations" description="Says $4.2M as 4.2 million dollars and Q3 as Q three before the engine reads it. Turn off for engines that handle this better themselves.">
        <Toggle label="Expand numbers and abbreviations" value={normalizeOn()} onChange={(v) => save({ normalize: { ...s().normalize, [s().engine]: v } })} />
      </SettingRow>

      <SettingHeading>While reading</SettingHeading>
      <SettingRow name="Highlight the sentence" description="Marks the sentence being read in reading view and in the editor.">
        <Toggle label="Highlight the sentence" value={s().highlight} onChange={(v) => save({ highlight: v })} />
      </SettingRow>
      <SettingRow name="Follow the reading position" description="Scrolls the note along. Scrolling by hand pauses this until you choose Back to reading position.">
        <Toggle label="Follow the reading position" value={s().followScroll} onChange={(v) => save({ followScroll: v })} />
      </SettingRow>

      <SettingHeading>What to read</SettingHeading>
      <SettingRow name="Tables" description="Automatic reads tables of up to 8 rows and 5 columns row by row, and announces larger ones.">
        <Select<TableMode> aria-label="Tables" value={s().prep.tables} options={[{ value: 'auto', label: 'Automatic' }, { value: 'rows', label: 'Read row by row' }, { value: 'skip', label: 'Skip' }]} onChange={(v) => prep({ tables: v })} />
      </SettingRow>
      <SettingRow name="Read code blocks" description="Off announces each block, such as 'Code block, Python, 12 lines'.">
        <Toggle label="Read code blocks" value={s().prep.readCode} onChange={(v) => prep({ readCode: v })} />
      </SettingRow>
      <SettingRow name="Read math" description="Off says 'equation' in place of each formula.">
        <Toggle label="Read math" value={s().prep.readMath} onChange={(v) => prep({ readMath: v })} />
      </SettingRow>
      <SettingRow name="Read footnotes" description="Reads footnote text where it is written. Footnote numbers are never read.">
        <Toggle label="Read footnotes" value={s().prep.readFootnotes} onChange={(v) => prep({ readFootnotes: v })} />
      </SettingRow>
      <SettingRow name="Say 'Section' before headings">
        <Toggle label="Say Section before headings" value={s().prep.headingCue} onChange={(v) => prep({ headingCue: v })} />
      </SettingRow>
      <SettingRow name="Say 'done' or 'to do' before tasks">
        <Toggle label="Say done or to do before tasks" value={s().prep.taskCues} onChange={(v) => prep({ taskCues: v })} />
      </SettingRow>
      <SettingRow name="Read the title property first">
        <Toggle label="Read the title property first" value={s().prep.frontmatterTitle} onChange={(v) => prep({ frontmatterTitle: v })} />
      </SettingRow>
      <SettingRow name="Skip web clipping leftovers" description="Drops share buttons, navigation lists and photo credits that clipped articles carry.">
        <Toggle label="Skip web clipping leftovers" value={s().prep.clipperCleanup} onChange={(v) => prep({ clipperCleanup: v })} />
      </SettingRow>

      <SettingHeading>Engine trial</SettingHeading>
      <SettingRow name="Rate voices while listening" description="Adds a star button to the player. Ratings stay on this device until you export them.">
        <Toggle label="Rate voices while listening" value={s().trial} onChange={(v) => save({ trial: v })} />
      </SettingRow>
      <SettingRow name="Export ratings" description={`${ratingCount()} saved. Creates a note with a summary per engine and voice.`}>
        <Button type="button" onClick={() => void app.commands.execute('read-aloud:export-ratings')}>
          Export as note
        </Button>
      </SettingRow>
    </div>
  );
}
