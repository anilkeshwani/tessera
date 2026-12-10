import type { EngineBudget, EngineInfo, VoiceInfo } from '../../src/features/readAloud/engines/types';

/**
 * `engines.json` in a voice lab folder: the engines that lab's own helper runs. The file comes from
 * a folder the user picked, so it is untrusted input. Every field is checked against a closed schema
 * (unknown keys are refused), text is plain and short, and paths are relative to the lab folder;
 * `voiceLab.ts` then confines them to the folder after resolving symlinks. See docs/READ_ALOUD.md,
 * "Lab manifests".
 */

export const LAB_MANIFEST = 'engines.json';
export const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_ENGINES = 32;

/**
 * Sandbox allowances a manifest may ask for, mapped to the profile lines they add. Empty until a
 * real helper run shows a denial that one specific allowance fixes; a name not listed here is refused.
 */
export const SANDBOX_ALLOWANCES: Record<string, string[]> = {};

/** How the app starts one manifest engine's helper. Paths are relative to the lab folder. */
export interface ManifestLaunch {
  /** A Python environment under `env/`; the helper is then `env/<env>/bin/python -u <script>`. */
  env?: string;
  script?: string;
  /** A native helper program inside the lab folder, started directly. */
  command?: string;
  /** Extra arguments before the `--model-dir DIR --id ID` the app appends. */
  args: string[];
}

export interface ManifestEngine {
  info: EngineInfo;
  launch: ManifestLaunch;
  /** Model folders under `models/`, each listed by `models/<dir>.manifest.json`. The first is `--model-dir`. */
  models: string[];
  /** Keys of `SANDBOX_ALLOWANCES`. */
  sandbox: string[];
}

export interface ParsedManifest {
  engines: ManifestEngine[];
  /** One line per refused engine or field; the rest of the file still counts. */
  problems: string[];
}

type Obj = Record<string, unknown>;

class Invalid extends Error {}

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function keys(o: Obj, allowed: string[], where: string): void {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Invalid(`${where}: unknown field ${JSON.stringify(extra[0].slice(0, 40))}`);
}

/** Plain text: no markup, no control characters, at most `max` characters. */
function plain(v: unknown, where: string, max: number, optional = false): string | undefined {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Invalid(`${where} must be text of 1 to ${max} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[<>\u0000-\u001f\u007f\u2028\u2029]/.test(v)) throw new Invalid(`${where} must be plain text`);
  return v;
}

function matching(v: unknown, re: RegExp, where: string): string {
  if (typeof v !== 'string' || !re.test(v)) throw new Invalid(`${where} is not valid`);
  return v;
}

function num(v: unknown, where: string, min: number, max: number, optional = false): number | undefined {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Invalid(`${where} must be a number from ${min} to ${max}`);
  return v;
}

function list(v: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new Invalid(`${where} must list ${min} to ${max} items`);
  return v;
}

const ID = /^[a-z][a-z0-9-]{1,47}$/;
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const VOICE_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/** A path relative to the lab folder, with no `..`, no absolute start and only plain characters. */
export function relPath(v: unknown, where: string): string {
  const p = matching(v, /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/, where);
  if (p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) throw new Invalid(`${where} must stay inside the lab folder`);
  return p;
}

function voice(v: unknown, where: string): VoiceInfo {
  if (!isObj(v)) throw new Invalid(`${where} must be an object`);
  keys(v, ['id', 'name', 'lang', 'description'], where);
  return {
    id: matching(v.id, VOICE_ID, `${where}.id`),
    name: plain(v.name, `${where}.name`, 60)!,
    lang: matching(v.lang, LANG, `${where}.lang`),
    description: plain(v.description, `${where}.description`, 80, true),
  };
}

function budget(v: unknown, where: string): EngineBudget {
  if (!isObj(v)) throw new Invalid(`${where} must be an object`);
  keys(v, ['realTimeFactor', 'loadedRealTimeFactor', 'memoryMb', 'firstAudioMs', 'measuredOn'], where);
  return {
    realTimeFactor: num(v.realTimeFactor, `${where}.realTimeFactor`, 0.01, 10_000)!,
    loadedRealTimeFactor: num(v.loadedRealTimeFactor, `${where}.loadedRealTimeFactor`, 0.01, 10_000)!,
    memoryMb: num(v.memoryMb, `${where}.memoryMb`, 1, 1_048_576)!,
    firstAudioMs: num(v.firstAudioMs, `${where}.firstAudioMs`, 0, 600_000)!,
    measuredOn: plain(v.measuredOn, `${where}.measuredOn`, 80)!,
  };
}

function engine(v: unknown, where: string, taken: Set<string>): ManifestEngine {
  if (!isObj(v)) throw new Invalid(`${where} must be an object`);
  keys(v, ['id', 'name', 'maker', 'description', 'runtime', 'languages', 'voices', 'sampleRate', 'license', 'launch', 'models', 'measured', 'chunking', 'loudness', 'latinOnly', 'normalize', 'trialOnly', 'sandbox'], where);
  const id = matching(v.id, ID, `${where}.id`);
  if (taken.has(id)) throw new Invalid(`${where}: the id ${id} is already taken by another engine`);
  const at = `engine ${id}`;
  const languages = list(v.languages, `${at}: languages`, 1, 16).map((l, i) => matching(l, LANG, `${at}: languages[${i}]`));
  const voices = list(v.voices, `${at}: voices`, 1, 64).map((x, i) => voice(x, `${at}: voices[${i}]`));
  if (new Set(voices.map((x) => x.id)).size !== voices.length) throw new Invalid(`${at}: voice ids repeat`);

  if (!isObj(v.license)) throw new Invalid(`${at}: license must be an object`);
  keys(v.license, ['id', 'summary', 'url'], `${at}: license`);
  const url = v.license.url === undefined ? undefined : plain(v.license.url, `${at}: license.url`, 300);
  if (url !== undefined && !/^https:\/\/[A-Za-z0-9.-]+(\/[^\s"'`]*)?$/.test(url)) throw new Invalid(`${at}: license.url must be an https address`);
  const license = { id: plain(v.license.id, `${at}: license.id`, 60)!, summary: plain(v.license.summary, `${at}: license.summary`, 400)!, url };

  if (!isObj(v.launch)) throw new Invalid(`${at}: launch must be an object`);
  keys(v.launch, ['env', 'script', 'command', 'args'], `${at}: launch`);
  const l = v.launch;
  const launch: ManifestLaunch = { args: [] };
  if (l.command !== undefined) {
    if (l.env !== undefined || l.script !== undefined) throw new Invalid(`${at}: launch takes either command or env and script`);
    launch.command = relPath(l.command, `${at}: launch.command`);
  } else {
    launch.env = matching(l.env, NAME, `${at}: launch.env`);
    launch.script = relPath(l.script, `${at}: launch.script`);
  }
  if (l.args !== undefined) {
    launch.args = list(l.args, `${at}: launch.args`, 0, 16).map((a, i) => {
      // eslint-disable-next-line no-control-regex
      if (typeof a !== 'string' || a.length > 200 || /[\u0000-\u001f\u007f]/.test(a)) throw new Invalid(`${at}: launch.args[${i}] is not valid`);
      if (a === '--model-dir' || a === '--id') throw new Invalid(`${at}: launch.args may not set ${a}; the app passes it`);
      return a;
    });
  }

  const models = list(v.models, `${at}: models`, 1, 8).map((m, i) => matching(m, NAME, `${at}: models[${i}]`));
  if (models.some((m) => m.startsWith('.'))) throw new Invalid(`${at}: model folders may not start with a dot`);
  const sandbox = v.sandbox === undefined ? [] : list(v.sandbox, `${at}: sandbox`, 0, 8).map((s, i) => {
    if (typeof s !== 'string' || !Object.prototype.hasOwnProperty.call(SANDBOX_ALLOWANCES, s)) throw new Invalid(`${at}: sandbox[${i}] is not an allowance this app grants`);
    return s;
  });
  const chunking = v.chunking === undefined ? 'sentence' : v.chunking;
  if (chunking !== 'sentence') throw new Invalid(`${at}: chunking must be "sentence"`);
  for (const flag of ['latinOnly', 'normalize', 'trialOnly'] as const) {
    if (v[flag] !== undefined && typeof v[flag] !== 'boolean') throw new Invalid(`${at}: ${flag} must be true or false`);
  }

  const info: EngineInfo = {
    id,
    name: plain(v.name, `${at}: name`, 60)!,
    maker: plain(v.maker, `${at}: maker`, 60, true),
    description: plain(v.description, `${at}: description`, 300)!,
    runtimeName: plain(v.runtime, `${at}: runtime`, 32, true),
    runtime: 'helper',
    output: 'pcm',
    voices: voices.map((x) => ({ ...x, lang: x.lang || languages[0] })),
    files: [],
    license,
    chunking: { kind: 'sentence' },
    usesContext: false,
    normalize: v.normalize === undefined ? true : (v.normalize as boolean),
    sampleRate: num(v.sampleRate, `${at}: sampleRate`, 8000, 192_000)!,
    latinOnly: v.latinOnly === undefined ? !languages.some((x) => !x.startsWith('en')) : (v.latinOnly as boolean),
    loudness: num(v.loudness, `${at}: loudness`, -60, 0, true),
    trialOnly: (v.trialOnly as boolean | undefined) || undefined,
    voiceLab: true,
    budget: v.measured === undefined ? undefined : budget(v.measured, `${at}: measured`),
  };
  if (!Number.isInteger(info.sampleRate)) throw new Invalid(`${at}: sampleRate must be a whole number`);
  return { info, launch, models, sandbox };
}

/**
 * Parses the text of an `engines.json`. `reserved` holds ids the app already uses (the built-in
 * catalog); an engine that reuses one is refused. A broken engine is refused on its own.
 */
export function parseLabManifest(text: string, reserved: Set<string>): ParsedManifest {
  if (text.length > MAX_MANIFEST_BYTES) return { engines: [], problems: [`${LAB_MANIFEST} is larger than ${MAX_MANIFEST_BYTES / 1024} KB`] };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { engines: [], problems: [`${LAB_MANIFEST} is not valid JSON`] };
  }
  try {
    if (!isObj(doc)) throw new Invalid(`${LAB_MANIFEST} must hold an object`);
    keys(doc, ['schema', 'engines'], LAB_MANIFEST);
    if (doc.schema !== 1) throw new Invalid(`${LAB_MANIFEST}: schema must be 1`);
    const items = list(doc.engines, `${LAB_MANIFEST}: engines`, 1, MAX_ENGINES);
    const taken = new Set(reserved);
    const out: ParsedManifest = { engines: [], problems: [] };
    items.forEach((item, i) => {
      try {
        const e = engine(item, `engines[${i}]`, taken);
        taken.add(e.info.id);
        out.engines.push(e);
      } catch (err) {
        if (!(err instanceof Invalid)) throw err;
        out.problems.push(err.message);
      }
    });
    return out;
  } catch (err) {
    if (!(err instanceof Invalid)) throw err;
    return { engines: [], problems: [err.message] };
  }
}
