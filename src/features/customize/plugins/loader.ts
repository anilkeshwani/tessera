import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { PluginApi, PluginInstance, PluginManifest, PluginSettingValue } from '@/core/pluginApi';
import { PLUGINS_DIR, baseName, listEntries, readJsonOptional } from '../shared';
import { createTrustStore, localDeviceStore, sha256Hex, vaultIdentity, type DeviceStore } from './deviceStore';
import { createPluginHost, pluginDir, type EditorRegistry, type HostDeps, type PluginHost } from './api';

declare const __APP_VERSION__: string | undefined;

/** `review`: the plugin's files differ from the ones the user approved on this device. */
export type PluginStatus = 'disabled' | 'loading' | 'enabled' | 'error' | 'review';

export interface PluginRecord {
  /** Folder name. */
  id: string;
  dir: string;
  /** Null when `manifest.json` is missing or invalid. */
  manifest: PluginManifest | null;
  status: PluginStatus;
  error?: string;
}

export interface LoaderDeps {
  /** Turns the text of `main.js` into a module namespace. Defaults to a Blob URL dynamic import. */
  evaluate?: (code: string, id: string) => Promise<unknown>;
  registry?: () => Promise<EditorRegistry | null>;
  appVersion?: string;
  settingsComponent?: HostDeps['settingsComponent'];
  /** Where trust decisions live. Defaults to localStorage. Never the vault. */
  deviceStore?: DeviceStore;
  /** Overrides the vault identity used as the storage key. */
  identity?: string;
  /** Milliseconds `onload` may take before the plugin counts as failed. */
  loadTimeoutMs?: number;
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isEsmSource(code: string): boolean {
  return /^\s*(?:export\s|import\s*[\w{*'"])/m.test(code);
}

/** Wraps CommonJS-style code (`module.exports = ...`) as an ES module that default-exports it. */
export function toEsm(code: string): string {
  if (isEsmSource(code)) return code;
  return `const module = { exports: {} };\nconst exports = module.exports;\n${code}\n;export default module.exports;\n`;
}

export async function evaluateWithBlob(code: string): Promise<unknown> {
  const url = URL.createObjectURL(new Blob([toEsm(code)], { type: 'text/javascript' }));
  try {
    return await import(/* @vite-ignore */ url);
  } catch (err) {
    if (err instanceof SyntaxError) throw err;
    throw new Error(`The browser refused to run the plugin script (${(err as Error).message}). A content security policy may block blob: scripts.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Dotted numeric comparison: "0.10.0" > "0.9.0". Missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function parseManifest(raw: unknown, folder?: string): { manifest: PluginManifest } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'manifest.json is missing or is not a JSON object' };
  const r = raw as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : undefined);
  const id = str('id');
  if (!id || !ID_RE.test(id)) return { error: 'manifest "id" must use lowercase letters, digits, "-" and "_"' };
  if (folder !== undefined && id !== folder) return { error: `manifest id "${id}" does not match the folder name "${folder}"` };
  const name = str('name');
  const version = str('version');
  if (!name) return { error: 'manifest "name" is required' };
  if (!version) return { error: 'manifest "version" is required' };
  return {
    manifest: {
      id, name, version,
      minAppVersion: str('minAppVersion') ?? '0.0.0',
      description: str('description') ?? '',
      author: str('author') ?? '',
      isDesktopOnly: r.isDesktopOnly === true ? true : undefined,
    },
  };
}

function instantiate(mod: unknown, api: PluginApi): PluginInstance {
  const m = mod as Record<string, unknown> | null;
  let exp: unknown = m && typeof m === 'object' && 'default' in m ? m.default : m;
  const o = exp as Record<string, unknown> | null;
  if (o && typeof o === 'object' && 'default' in o && typeof o.onload !== 'function') exp = o.default;
  if (typeof exp === 'function') {
    const F = exp as new (api: PluginApi) => PluginInstance;
    try {
      return new F(api);
    } catch (err) {
      if (err instanceof TypeError && /constructor/i.test(err.message)) return (exp as (api: PluginApi) => PluginInstance)(api);
      throw err;
    }
  }
  const inst = exp as PluginInstance | null;
  if (inst && typeof inst.onload === 'function') return inst;
  throw new Error('main.js must default-export an object with onload(api), or a class with that method');
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error(`${what} took longer than ${Math.round(ms / 1000)} seconds`)), ms)))]).finally(() => clearTimeout(t));
}

/** SHA-256 hex digests of the files an approval covers. */
export interface PluginHashes {
  main: string;
  manifest: string;
}

export interface PluginManager {
  records: Accessor<PluginRecord[]>;
  /** True when plugins may run (safe mode off). */
  pluginsEnabled: Accessor<boolean>;
  /** True when the user turned this plugin on (it runs only while plugins are enabled and its files are approved). */
  isWanted(id: string): boolean;
  /** False when the device has no storage for trust decisions, so plugins cannot be enabled. */
  readonly canTrust: boolean;
  /** Details to show before approving, or null when the current files are already approved. */
  needsApproval(id: string): Promise<{ name: string; version: string; size: number; hashes: PluginHashes } | null>;
  /** Reads the plugins folder, then loads every plugin the user turned on when safe mode is off. */
  init(): Promise<void>;
  scan(): Promise<void>;
  setPluginsEnabled(on: boolean): Promise<void>;
  /**
   * Turns a plugin on. Code that is not already approved on this device needs `reviewed`, the hashes
   * `needsApproval` returned for the dialog the user confirmed. Fails when the files changed since.
   */
  enable(id: string, reviewed?: PluginHashes): Promise<void>;
  disable(id: string): Promise<void>;
  reload(id: string): Promise<void>;
  /** Writes manifest.json and main.js (from picked files or a sample) and rescans. Returns the plugin id. */
  install(files: { name: string; text: string }[]): Promise<string>;
  uninstall(id: string): Promise<void>;
  dispose(): Promise<void>;
}

export function createPluginManager(app: App, deps: LoaderDeps = {}): PluginManager {
  const [records, setRecords] = createSignal<PluginRecord[]>([]);
  // Trust lives on this device, keyed by vault identity. Settings inside the vault never decide what runs.
  const trust = createTrustStore(deps.deviceStore ?? localDeviceStore(), deps.identity ?? vaultIdentity(app));
  const [trustVersion, setTrustVersion] = createSignal(0);
  const readTrust = () => trust.read();
  const writeTrust = (t: ReturnType<typeof trust.read>) => {
    trust.write(t);
    setTrustVersion((v) => v + 1);
  };
  const [pluginsEnabled, setPluginsEnabledSignal] = createSignal(readTrust().enabled);
  const appVersion = deps.appVersion ?? (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0');
  const evaluate = deps.evaluate ?? ((code) => evaluateWithBlob(code));
  const timeoutMs = deps.loadTimeoutMs ?? 10_000;
  const live = new Map<string, { host: PluginHost; inst: PluginInstance }>();
  const queues = new Map<string, Promise<unknown>>();
  let registry: EditorRegistry | null | undefined;

  const patch = (id: string, p: Partial<PluginRecord>) => setRecords((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const find = (id: string) => records().find((r) => r.id === id);
  /** Operations on one plugin run one at a time, so a disable during a slow load waits for it. */
  const queue = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(fn);
    queues.set(id, run);
    return run;
  };

  async function readRecord(id: string, prev?: PluginRecord): Promise<PluginRecord> {
    const dir = pluginDir(id);
    const parsed = parseManifest(await readJsonOptional(app.fs, `${dir}/manifest.json`), id);
    const status: PluginStatus = prev && (live.has(id) || prev.status === 'review') ? prev.status : 'disabled';
    if ('error' in parsed) return { id, dir, manifest: null, status: 'error', error: parsed.error };
    return { id, dir, manifest: parsed.manifest, status, error: prev?.status === 'error' && !live.has(id) ? prev.error : undefined };
  }

  async function scan(): Promise<void> {
    const folders = (await listEntries(app.fs, PLUGINS_DIR)).filter((e) => e.stat.type === 'folder').map((e) => baseName(e.path)).sort();
    const prev = new Map(records().map((r) => [r.id, r]));
    setRecords(await Promise.all(folders.map((id) => readRecord(id, prev.get(id)))));
  }

  /** Reads the two files that make up a plugin and hashes exactly the text that would run. */
  async function readFiles(id: string): Promise<{ code: string; manifestText: string; main: string; manifest: string }> {
    const dir = pluginDir(id);
    let code: string;
    try {
      code = await app.fs.readText(`${dir}/main.js`);
    } catch {
      throw new Error('main.js is missing');
    }
    let manifestText: string;
    try {
      manifestText = await app.fs.readText(`${dir}/manifest.json`);
    } catch {
      throw new Error('manifest.json is missing');
    }
    return { code, manifestText, main: await sha256Hex(code), manifest: await sha256Hex(manifestText) };
  }

  async function loadNow(id: string): Promise<void> {
    const rec = find(id);
    if (!rec?.manifest || live.has(id)) return;
    patch(id, { status: 'loading', error: undefined });
    let host: PluginHost | null = null;
    try {
      const files = await readFiles(id);
      const approved = readTrust().approved[id];
      if (!approved || approved.main !== files.main || approved.manifest !== files.manifest) {
        patch(id, { status: 'review', error: 'Changed since you approved it. Review before it runs.' });
        return;
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(files.manifestText);
      } catch {
        throw new Error('manifest.json is not valid JSON');
      }
      const parsed = parseManifest(parsedJson, id);
      if ('error' in parsed) throw new Error(parsed.error);
      const manifest = parsed.manifest;
      if (compareVersions(manifest.minAppVersion, appVersion) > 0) throw new Error(`needs Tessera ${manifest.minAppVersion} or newer (this is ${appVersion})`);
      if (registry === undefined) registry = (await deps.registry?.().catch(() => null)) ?? null;
      const code = files.code;
      const mod = await evaluate(code, id);
      let initial: Record<string, PluginSettingValue> = {};
      const saved = await readJsonOptional(app.fs, `${rec.dir}/settings.json`);
      if (saved && typeof saved === 'object') initial = saved as Record<string, PluginSettingValue>;
      host = createPluginHost(app, manifest, { registry: registry ?? null, appVersion, settingsComponent: deps.settingsComponent, initialSettings: initial });
      const inst = instantiate(mod, host.api);
      live.set(id, { host, inst });
      await withTimeout(Promise.resolve(inst.onload(host.api)), timeoutMs, 'onload');
      patch(id, { status: 'enabled' });
    } catch (err) {
      host?.teardown();
      live.delete(id);
      console.error(`plugin "${id}" failed to load`, err);
      patch(id, { status: 'error', error: (err as Error)?.message ?? String(err) });
    }
  }

  async function unloadNow(id: string): Promise<void> {
    const entry = live.get(id);
    if (entry) {
      live.delete(id);
      try {
        await withTimeout(Promise.resolve(entry.inst.onunload?.()), timeoutMs, 'onunload');
      } catch (err) {
        console.error(`plugin "${id}" onunload failed`, err);
      }
      entry.host.teardown();
    }
    const rec = find(id);
    if (rec && rec.status !== 'error' && rec.status !== 'review') patch(id, { status: 'disabled' });
  }

  const manager: PluginManager = {
    records,
    pluginsEnabled,
    canTrust: trust.available,
    isWanted: (id) => (trustVersion(), readTrust().on.includes(id)),
    async needsApproval(id) {
      const rec = find(id);
      const files = await readFiles(id);
      const a = readTrust().approved[id];
      if (a && a.main === files.main && a.manifest === files.manifest) return null;
      return { name: rec?.manifest?.name ?? id, version: rec?.manifest?.version ?? '?', size: new TextEncoder().encode(files.code).length, hashes: { main: files.main, manifest: files.manifest } };
    },
    async init() {
      await scan();
      if (!pluginsEnabled()) return;
      await Promise.all(readTrust().on.map((id) => queue(id, () => loadNow(id))));
    },
    scan,
    async setPluginsEnabled(on) {
      if (on && !trust.available) throw new Error('This device has no storage for plugin approvals, so plugins stay off');
      setPluginsEnabledSignal(on);
      writeTrust({ ...readTrust(), enabled: on });
      await Promise.all(readTrust().on.map((id) => queue(id, () => (on ? loadNow(id) : unloadNow(id)))));
    },
    /** Approves the current files of the plugin (the caller has asked the user) and turns it on. */
    async enable(id, reviewed) {
      if (!trust.available) throw new Error('This device has no storage for plugin approvals, so plugins stay off');
      const files = await readFiles(id);
      const t = readTrust();
      const same = (h?: PluginHashes) => !!h && h.main === files.main && h.manifest === files.manifest;
      // Approval covers exactly the code the user was shown, so files swapped during the dialog are refused.
      if (!same(t.approved[id]) && !same(reviewed)) throw new Error(`${id} changed since it was reviewed. Review it again before enabling.`);
      writeTrust({ ...t, on: t.on.includes(id) ? t.on : [...t.on, id], approved: { ...t.approved, [id]: { main: files.main, manifest: files.manifest } } });
      if (pluginsEnabled()) await queue(id, () => loadNow(id));
    },
    async disable(id) {
      const t = readTrust();
      writeTrust({ ...t, on: t.on.filter((p) => p !== id) });
      await queue(id, async () => {
        await unloadNow(id);
        const rec = find(id);
        if (rec?.manifest) patch(id, { status: 'disabled', error: undefined });
      });
    },
    async reload(id) {
      await queue(id, async () => {
        await unloadNow(id);
        setRecords(await Promise.all(records().map((r) => (r.id === id ? readRecord(id) : r))));
        if (pluginsEnabled() && readTrust().on.includes(id)) await loadNow(id);
      });
    },
    async install(files) {
      const byName = (n: string) => files.find((f) => f.name.toLowerCase() === n);
      const manifestFile = byName('manifest.json');
      const main = byName('main.js');
      if (!manifestFile || !main) throw new Error('Pick manifest.json and main.js together');
      let raw: unknown;
      try {
        raw = JSON.parse(manifestFile.text);
      } catch {
        throw new Error('manifest.json is not valid JSON');
      }
      const parsed = parseManifest(raw);
      if ('error' in parsed) throw new Error(parsed.error);
      const id = parsed.manifest.id;
      await queue(id, () => unloadNow(id));
      const dir = pluginDir(id);
      await app.fs.writeText(`${dir}/manifest.json`, manifestFile.text);
      await app.fs.writeText(`${dir}/main.js`, main.text);
      // The user picked these files or clicked a sample's Install button, so this is the approval.
      if (trust.available) {
        const t = readTrust();
        writeTrust({ ...t, approved: { ...t.approved, [id]: { main: await sha256Hex(main.text), manifest: await sha256Hex(manifestFile.text) } } });
      }
      await scan();
      return id;
    },
    async uninstall(id) {
      await queue(id, async () => {
        await unloadNow(id);
        await app.fs.remove(pluginDir(id));
      });
      const t = readTrust();
      const { [id]: _gone, ...approved } = t.approved;
      writeTrust({ ...t, on: t.on.filter((p) => p !== id), approved });
      await scan();
    },
    async dispose() {
      await Promise.all([...live.keys()].map((id) => queue(id, () => unloadNow(id))));
    },
  };
  return manager;
}
