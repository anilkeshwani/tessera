import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { basename, isInside, normalizePath } from '@/core/path';
import type { DeviceStore } from '@/features/customize/plugins/deviceStore';
import { LOCK_FILE } from '@/features/encryption/lockNames';
import { lockRootsKey } from '@/features/encryption/startupGuard';
import { foldPath } from './policy';
import { type AgentConsent, type ConsentStore, DEFAULT_CONSENT, type Exclusion, type PermissionMode, type VaultLink } from './types';

const NAMESPACE = 'tessera:agent:';
/** Limits of `AgentStartOptions.exclude` in the main process, which refuses to start past them. */
const MAX_PATHS = 500;
/** Links followed for one path before it counts as a loop. */
const MAX_HOPS = 20;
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

export function createConsentStore(device: DeviceStore, identity: string): ConsentStore & { dispose(): void } {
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
  // Fires only for changes made in other windows. A null key means that the whole storage was cleared.
  const onStorage = (e: StorageEvent) => {
    if (device.available && (e.key === key || e.key === null)) setConsent(load());
  };
  const target = typeof window === 'undefined' ? undefined : window;
  target?.addEventListener('storage', onStorage);
  return {
    available: device.available,
    consent,
    update(patch) {
      // Another window on this vault may have saved an exclusion since this one loaded.
      const next = cleanConsent({ ...(device.available ? load() : consent()), ...patch });
      if (device.available) device.set(key, JSON.stringify(next));
      setConsent(next);
    },
    dispose: () => target?.removeEventListener('storage', onStorage),
  };
}

/** Ciphertext, wrapped keys and lock files of the encryption feature, for locked folders and single locked notes. */
function isLockData(path: string): boolean {
  const name = basename(path).toLowerCase();
  return name.endsWith('.age') || name.endsWith(LOCK_FILE);
}

export function createExclusion(app: App, consent: ConsentStore): Exclusion {
  let links: readonly VaultLink[] = [];
  /** By folded link path. */
  let linkTargets = new Map<string, { path: string; folded: string } | null>();
  let rawRoots: string | null = null;
  let roots: string[] = [];
  let source: string[] | undefined;
  /** What the user excluded or locked, plus where those entries lead. */
  let required: string[] = [];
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
  function refreshEntries(): void {
    const locks = lockRoots();
    const { exclude } = consent.consent();
    if (source === exclude) return;
    source = exclude;
    required = [...new Set([...exclude, ...locks].flatMap(withTargets))];
    folded = required.map(foldPath);
  }

  /** The path with its first link replaced by the link's target: null when that is outside, the same path when it has no link. */
  function follow(path: string, isFolded: boolean): string | null {
    for (let end = path.indexOf('/'); ; end = path.indexOf('/', end + 1)) {
      const head = end < 0 ? path : path.slice(0, end);
      const target = linkTargets.get(isFolded ? head : foldPath(head));
      if (target === null) return null;
      if (target) {
        const to = isFolded ? target.folded : target.path;
        return to ? to + path.slice(head.length) : path.slice(head.length + 1);
      }
      if (end < 0) return path;
    }
  }

  /** An entry and every path it leads to. Cased as on disk, because the CLI's rules are matched by exact spelling. */
  function withTargets(entry: string): string[] {
    const out = [entry];
    for (let hop = 0; linkTargets.size && hop < MAX_HOPS; hop++) {
      const next = follow(out[hop], false);
      if (next === null || next === out[hop]) break;
      out.push(next);
    }
    return out;
  }

  function isExcluded(path: string): boolean {
    if (isLockData(path)) return true;
    refreshEntries();
    const entries = folded;
    if (!entries.length && !linkTargets.size) return false;
    let p = foldPath(path);
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      if (isLockData(p) || entries.some((e) => isInside(p, e))) return true;
      const next = linkTargets.size ? follow(p, true) : p;
      if (next === p) return false;
      if (next === null) return true;
      p = next;
    }
    return true;
  }

  /** Names under which links make excluded files reachable. */
  function aliases(): string[] {
    refreshEntries();
    const names = links.flatMap(({ path, target }) => {
      if (target === null) return [];
      if (isExcluded(path)) return [path];
      const depth = target ? target.split('/').length : 0;
      return required.filter((e) => isInside(foldPath(e), foldPath(target))).map((e) => `${path}/${e.split('/').slice(depth).join('/')}`);
    });
    // The rule for an excluded folder already covers the links inside it.
    return [...new Set(names)].filter((p) => !required.some((e) => isInside(p, e))).sort();
  }

  function split(): { paths: string[]; unprotected: string[] } {
    const names = aliases();
    const usable = names.filter((p) => !UNSAFE_IN_RULE.test(p));
    const room = Math.max(0, MAX_PATHS - required.length);
    const kept = new Set(usable.slice(0, room));
    // Links that leave the vault hide no excluded file, and the policy judges them itself, so they take what room is left.
    const outside = links.flatMap((l) => (l.target === null && !UNSAFE_IN_RULE.test(l.path) && !required.includes(l.path) ? [l.path] : []));
    return {
      paths: [...required, ...[...kept, ...outside.sort().slice(0, room - kept.size)].sort()],
      unprotected: names.filter((p) => !kept.has(p) && !folded.some((e) => isInside(foldPath(p), e))),
    };
  }

  return {
    isExcluded,
    setLinks(next) {
      links = next;
      linkTargets = new Map(next.map((l) => [foldPath(l.path), l.target === null ? null : { path: l.target, folded: foldPath(l.target) }]));
      source = undefined;
    },
    paths: () => split().paths,
    unprotected: () => split().unprotected,
    active() {
      refreshEntries();
      return required.length > 0;
    },
  };
}
