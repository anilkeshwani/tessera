import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { basename, isInside, normalizePath } from '@/core/path';
import type { DeviceStore } from '@/features/customize/plugins/deviceStore';
import { LOCK_FILE } from '@/features/encryption/lockNames';
import { lockRootsKey } from '@/features/encryption/startupGuard';
import { foldPath } from './policy';
import { type AgentConsent, type ConsentStore, DEFAULT_CONSENT, type PermissionMode } from './types';

const NAMESPACE = 'tessera:agent:';
/** Limits of `AgentStartOptions.exclude` in the main process, which refuses to start past them. */
const MAX_PATHS = 500;
const UNSAFE_IN_RULE = /[()*?[\]{}\\]/;
const MODES: readonly PermissionMode[] = ['ask', 'accept-edits', 'read-only'];

function cleanExclude(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_CONSENT.exclude];
  const byFold = new Map<string, string>();
  for (const entry of value) {
    const path = typeof entry === 'string' ? normalizePath(entry.trim()) : '';
    if (path && !byFold.has(foldPath(path))) byFold.set(foldPath(path), path);
  }
  return [...byFold.values()];
}

function cleanConsent(value: unknown): AgentConsent {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const flag = (key: 'allowShell' | 'allowWeb' | 'sandboxShell') => (typeof raw[key] === 'boolean' ? raw[key] : DEFAULT_CONSENT[key]);
  const cliPath = typeof raw.cliPath === 'string' ? raw.cliPath.trim() : '';
  return {
    mode: MODES.find((m) => m === raw.mode) ?? DEFAULT_CONSENT.mode,
    exclude: cleanExclude(raw.exclude),
    allowShell: flag('allowShell'),
    allowWeb: flag('allowWeb'),
    sandboxShell: flag('sandboxShell'),
    cliPath: /^(?:\/|[a-z]:[\\/])/i.test(cliPath) ? cliPath : DEFAULT_CONSENT.cliPath,
  };
}

export function createConsentStore(device: DeviceStore, identity: string): ConsentStore {
  const key = NAMESPACE + identity;
  const load = (): AgentConsent => {
    if (!device.available) return cleanConsent(null);
    try {
      return cleanConsent(JSON.parse(device.get(key) ?? 'null'));
    } catch {
      return cleanConsent(null);
    }
  };
  const [consent, setConsent] = createSignal(load());
  return {
    available: device.available,
    consent,
    update(patch) {
      // Another window on this vault may have saved an exclusion since this one loaded.
      const next = cleanConsent({ ...(device.available ? load() : consent()), ...patch });
      if (device.available) device.set(key, JSON.stringify(next));
      setConsent(next);
    },
  };
}

/** Ciphertext, wrapped keys and lock files of the encryption feature, for locked folders and single locked notes. */
function isLockData(path: string): boolean {
  const name = basename(path).toLowerCase();
  return name.endsWith('.age') || name.endsWith(LOCK_FILE);
}

export function createExclusion(app: App, consent: ConsentStore): { isExcluded(path: string): boolean; paths(): string[] } {
  let rawRoots: string | null = null;
  let roots: string[] = [];
  let source: string[] | undefined;
  let folded: string[] = [];

  /** Folder locks known on this device. "" is a lock on the whole vault. */
  function lockRoots(): string[] {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(lockRootsKey(app.vault));
    } catch {
      // No storage: the encryption feature could not record a root either.
    }
    if (raw === rawRoots) return roots;
    rawRoots = raw;
    source = undefined;
    try {
      const list: unknown = JSON.parse(raw ?? '[]');
      roots = Array.isArray(list) ? list.filter((r): r is string => typeof r === 'string').map(normalizePath) : [];
    } catch {
      roots = [];
    }
    return roots;
  }

  /** Cached because tools check every note of a large vault. */
  function foldedEntries(): string[] {
    const locks = lockRoots();
    const { exclude } = consent.consent();
    if (source !== exclude) {
      source = exclude;
      folded = [...exclude, ...locks].map(foldPath);
    }
    return folded;
  }

  const inEntry = (path: string) => {
    const entries = foldedEntries();
    if (!entries.length) return false;
    const p = foldPath(path);
    return entries.some((e) => isInside(p, e));
  };

  return {
    isExcluded: (path) => isLockData(path) || inEntry(path),
    paths() {
      const required = [...new Set([...consent.consent().exclude, ...lockRoots()])];
      // Single locked notes hold only ciphertext and the policy refuses them anyway, so they never block a start.
      const locked = app.vault.files().map((f) => f.path).filter((p) => isLockData(p) && !UNSAFE_IN_RULE.test(p) && !inEntry(p));
      return [...required, ...locked.sort().slice(0, Math.max(0, MAX_PATHS - required.length))];
    },
  };
}
