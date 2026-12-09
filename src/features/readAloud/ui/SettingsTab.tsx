import { createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { NativeReadAloudFiles } from '@/platform/tesseraNative';
import { Button, Select, SettingHeading, SettingRow, Slider, Toggle } from '@/ui/primitives';
import { engineEntries, refreshNativeEngines, visibleEngines } from '../engines/registry';
import type { EngineInfo } from '../engines/types';
import type { ReadAloudRuntime } from '../runtime';
import { RATE_STEPS, readSettings, writeSettings, type ReadAloudSettings } from '../settings';
import type { PrepOptions, TableMode } from '../text/types';
import { loadRatings } from './trial';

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

/** Asks before any download, naming every file, its size, where it comes from and the license. */
export function confirmDownload(app: App, info: EngineInfo): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v: boolean) => {
      if (answered) return;
      answered = true;
      resolve(v);
    };
    const total = info.files.reduce((n, f) => n + f.bytes, 0);
    const h = app.ui.modal({
      title: `Download ${info.name}?`,
      class: 'ra-download-dialog',
      content: (close) => {
        onCleanup(() => answer(false));
        return (
          <div class="ra-download">
            <p>
              {info.name} needs {formatBytes(total)} of model files. They are stored in the app's data folder, outside your vault, and can be deleted here at any time. Speech is made on this device; no text leaves it.
            </p>
            <table class="ra-files">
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

function EngineRow(props: { app: App; info: EngineInfo; selected: boolean; onSelect: () => void }) {
  const native = window.tesseraNative?.readAloud;
  const needsFiles = props.info.files.length > 0;
  const [files, { refetch }] = createResource(async (): Promise<NativeReadAloudFiles | null> => (needsFiles && native ? native.files(props.info.id) : null));
  const [progress, setProgress] = createSignal<number | null>(null);
  const size = () => (needsFiles ? formatBytes(props.info.files.reduce((n, f) => n + f.bytes, 0)) : 'Built in');
  const ready = () => !needsFiles || !!files()?.complete;

  const download = async () => {
    if (!native || !(await confirmDownload(props.app, props.info))) return;
    const off = native.onProgress((p) => {
      if (p.engineId === props.info.id) setProgress(p.overallTotal ? p.overallReceived / p.overallTotal : null);
    });
    setProgress(0);
    try {
      await native.download(props.info.id);
      props.app.ui.notice(`${props.info.name} is ready.`);
    } catch (err) {
      props.app.ui.notice(`The download of ${props.info.name} stopped: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      off();
      setProgress(null);
      void refetch();
    }
  };
  const remove = async () => {
    if (!native) return;
    const ok = await props.app.ui.confirm({ title: `Delete ${props.info.name}'s files?`, message: `This frees ${size()}. You can download them again later.`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await native.removeFiles(props.info.id);
    void refetch();
  };

  return (
    <div class="ra-engine" classList={{ 'is-selected': props.selected }} data-engine={props.info.id}>
      <label class="ra-engine-pick">
        <input type="radio" name="ra-engine" checked={props.selected} disabled={!ready()} onChange={props.onSelect} />
        <span class="ra-engine-name">{props.info.name}</span>
      </label>
      <div class="ra-engine-meta">
        <span>{props.info.description}</span>
        <span class="ra-engine-figures">
          {size()} · {props.info.license.id}
        </span>
      </div>
      <div class="ra-engine-actions">
        <Show when={needsFiles && native}>
          <Show
            when={progress() === null}
            fallback={
              <span class="ra-engine-progress">
                {progress() == null ? '' : `${Math.round((progress() ?? 0) * 100)}%`}
                <Button type="button" onClick={() => void native!.cancelDownload(props.info.id)}>
                  Cancel
                </Button>
              </span>
            }
          >
            <Show when={files()?.complete} fallback={<Button type="button" onClick={() => void download()}>{files()?.presentBytes ? 'Resume download' : 'Download'}</Button>}>
              <Button type="button" variant="ghost" onClick={() => void remove()}>
                Delete files
              </Button>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** Settings > Read aloud. */
export default function SettingsTab(props: { app: App; load: () => Promise<ReadAloudRuntime> }) {
  const app = props.app;
  const [s, setS] = createSignal<ReadAloudSettings>(readSettings(app));
  const save = (patch: Partial<ReadAloudSettings>) => setS(writeSettings(app, patch));
  const prep = (patch: Partial<PrepOptions>) => save({ prep: { ...s().prep, ...patch } });
  const [engines] = createResource(async () => {
    await refreshNativeEngines();
    return visibleEngines();
  });
  const hiddenDesktop = () => engineEntries().some((e) => !e.available() && e.info.runtime !== 'renderer');
  const [runtime] = createResource(() => props.load());
  const ctl = () => runtime()?.ctl;
  const [voices] = createResource(
    () => s().engine,
    async (id) => {
      const entry = visibleEngines().find((e) => e.info.id === id);
      if (!entry) return [];
      if (id === 'system' || entry.info.voices.length === 0) {
        const engine = await entry.create();
        return engine.voices();
      }
      return entry.info.voices;
    },
  );
  const currentInfo = () => visibleEngines().find((e) => e.info.id === s().engine)?.info;
  const normalizeOn = () => s().normalize[s().engine] ?? currentInfo()?.normalize ?? true;
  const ratingCount = () => loadRatings().length;

  const pickEngine = (id: string) => {
    save({ engine: id });
    void ctl()?.setEngine(id);
  };
  const pickVoice = (id: string) => {
    save({ voices: { ...s().voices, [s().engine]: id } });
    if (ctl()?.active() && ctl()?.engineId() === s().engine) ctl()?.setVoice(id);
  };

  return (
    <div class="settings-tab ra-settings">
      <SettingHeading>Engine</SettingHeading>
      <div class="ra-engines" role="radiogroup" aria-label="Speech engine">
        <For each={engines() ?? []}>{(e) => <EngineRow app={app} info={e.info} selected={s().engine === e.info.id} onSelect={() => pickEngine(e.info.id)} />}</For>
      </div>
      <Show when={!window.tesseraNative && hiddenDesktop()}>
        <p class="setting-row-desc">More engines are available in the desktop app.</p>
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
