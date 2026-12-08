import type { App } from '@/core/app';

/**
 * Per-device key-value storage for plugin trust decisions. A vault can arrive from someone else
 * (shared folder, git sync, zip), so nothing inside the vault may count as the user's consent.
 */
export interface DeviceStore {
  /** False when the platform has no usable storage. Plugins then stay off. */
  readonly available: boolean;
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const NAMESPACE = 'tessera:plugin-trust:';

export function localDeviceStore(): DeviceStore {
  let ls: Storage | null = null;
  try {
    ls = typeof localStorage === 'undefined' ? null : localStorage;
    ls?.getItem(NAMESPACE);
  } catch {
    ls = null;
  }
  const s = ls;
  return {
    available: !!s,
    get: (k) => { try { return s?.getItem(k) ?? null; } catch { return null; } },
    set: (k, v) => { try { s?.setItem(k, v); } catch { /* quota or privacy mode: trust is not recorded */ } },
    remove: (k) => { try { s?.removeItem(k); } catch { /* nothing to remove */ } },
  };
}

export function memoryDeviceStore(): DeviceStore {
  const m = new Map<string, string>();
  return { available: true, get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
}

/** Identity of this vault on this device: adapter kind, name and (on desktop) absolute path, or `host:path` for a remote vault. */
export function vaultIdentity(app: App): string {
  let abs = '';
  try {
    const remote = (app.fs as { vault?: { remote?: { host: string; path: string } } }).vault?.remote;
    abs = app.fs.absolutePath?.('') ?? (remote ? `${remote.host}:${remote.path}` : '');
  } catch {
    abs = '';
  }
  return [app.fs.kind, app.fs.name, abs].join('|');
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Approval {
  main: string;
  manifest: string;
}
export interface TrustState {
  /** The "Enable plugins" switch for this vault on this device. */
  enabled: boolean;
  /** Plugins the user turned on. */
  on: string[];
  /** Hashes of the main.js and manifest.json the user approved, per plugin id. */
  approved: Record<string, Approval>;
}

export interface TrustStore {
  available: boolean;
  read(): TrustState;
  write(s: TrustState): void;
}

export function createTrustStore(device: DeviceStore, identity: string): TrustStore {
  const key = NAMESPACE + identity;
  return {
    available: device.available,
    read() {
      const empty: TrustState = { enabled: false, on: [], approved: {} };
      if (!device.available) return empty;
      try {
        const raw = JSON.parse(device.get(key) ?? 'null');
        if (!raw || typeof raw !== 'object') return empty;
        const approved: Record<string, Approval> = {};
        for (const [id, a] of Object.entries((raw.approved ?? {}) as Record<string, Approval>)) {
          if (a && typeof a.main === 'string' && typeof a.manifest === 'string') approved[id] = { main: a.main, manifest: a.manifest };
        }
        return { enabled: raw.enabled === true, on: Array.isArray(raw.on) ? raw.on.filter((x: unknown): x is string => typeof x === 'string') : [], approved };
      } catch {
        return empty;
      }
    },
    write(s) {
      device.set(key, JSON.stringify(s));
    },
  };
}
