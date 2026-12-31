import { createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { basename, isInside, normalizePath } from '@/core/path';
import type { DeviceStore } from '@/features/customize/plugins/deviceStore';
import { LOCK_FILE } from '@/features/encryption/lockNames';
import { LOCK_ROOTS_EVENT, lockRootsKey } from '@/features/encryption/startupGuard';
import { isAgentProvider } from '@/platform/agentNative';
import { foldPath } from './policy';
import { type AgentConsent, type ConsentStore, DEFAULT_CONSENT, type Exclusion, type PermissionMode, type VaultLink } from './types';

const NAMESPACE = 'tessera:agent:';
/** Limits of `AgentStartOptions.exclude` in the main process, which refuses to start past them. */
const MAX_PATHS = 500;
/** Links followed for one path before it counts as a loop. */
const MAX_HOPS = 20;
/** Links that can stand one behind another in a name that `paths` lists. */
const MAX_ALIAS_ROUNDS = 5;
/** Always excluded: it holds the text of deleted notes. The main process adds its own rules for it. */
const TRASH = '.trash';
const UNSAFE_IN_RULE = /[()*?[\]{}\\]/;
const MODES: readonly PermissionMode[] = ['ask', 'accept-edits', 'read-only'];

function cleanExclude(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_CONSENT.exclude];
  // Spaces at the ends and the case can tell two files apart, so both are kept.
  const paths = value.map((entry) => (typeof entry === 'string' ? normalizePath(entry) : ''));
  return [...new Set(paths.filter(Boolean))];
}

function cleanPaths(value: unknown): AgentConsent['cliPaths'] {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const paths = Object.entries(raw).map(([provider, path]) => [provider, typeof path === 'string' ? path.trim() : ''] as const);
  return Object.fromEntries(paths.filter(([provider, path]) => isAgentProvider(provider) && /^(?:\/|[a-z]:[\\/])/i.test(path)));
}

function cleanConsent(value: unknown): AgentConsent {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const flag = (key: 'allowShell' | 'allowWeb' | 'sandboxShell') => (typeof raw[key] === 'boolean' ? raw[key] : DEFAULT_CONSENT[key]);
  return {
    provider: isAgentProvider(raw.provider) ? raw.provider : DEFAULT_CONSENT.provider,
    mode: MODES.find((m) => m === raw.mode) ?? DEFAULT_CONSENT.mode,
    exclude: cleanExclude(raw.exclude),
    allowShell: flag('allowShell'),
    allowWeb: flag('allowWeb'),
    sandboxShell: flag('sandboxShell'),
    cliPaths: cleanPaths(raw.cliPaths),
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
      const latest = device.available ? load() : consent();
      const change = typeof patch === 'function' ? patch(latest) : patch;
      if (!change) return;
      const next = cleanConsent({ ...latest, ...change });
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

/** The entries of the exclude list that nothing in the vault has the name of. */
export async function missingEntries(app: App, exclude: readonly string[]): Promise<string[]> {
  // `stat` fails for a link that leads out of the vault or nowhere, and the link itself is still there.
  const found = await Promise.all(exclude.map((path) => app.vault.fs.stat(path).then((stat) => stat !== null, () => true)));
  return exclude.filter((_, i) => !found[i]);
}

export function createExclusion(app: App, consent: ConsentStore): Exclusion & { dispose(): void } {
  let links: readonly VaultLink[] = [];
  /** By folded link path. A case-sensitive disk can hold several links that differ only in case, so each name has a list. */
  let linkTargets = new Map<string, ({ path: string; folded: string } | null)[]>();
  let rawRoots: string | null = null;
  let roots: string[] = [];
  let source: string[] | undefined;
  /** What the user excluded or locked, plus where those entries lead. */
  let required: string[] = [];
  let folded: string[] = [TRASH];
  /** What `names` returns, or null when it is not known yet. */
  let lastParts: string[] | null = null;
  const [locksChanged, setLocksChanged] = createSignal(undefined, { equals: false });
  const onStorage = (e: Event) => {
    if ([lockRootsKey(app.vault), null].includes((e as StorageEvent).key)) setLocksChanged();
  };
  const target = typeof window === 'undefined' ? undefined : window;
  target?.addEventListener(LOCK_ROOTS_EVENT, setLocksChanged);
  target?.addEventListener('storage', onStorage);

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
    folded = [TRASH, ...required.map(foldPath)];
    lastParts = null;
  }

  /** Every path that `path` leads to through one link. Null stands for a place outside the vault. */
  function follow(path: string, isFolded: boolean): (string | null)[] {
    const out: (string | null)[] = [];
    for (let end = path.indexOf('/'); ; end = path.indexOf('/', end + 1)) {
      const head = end < 0 ? path : path.slice(0, end);
      for (const target of linkTargets.get(isFolded ? head : foldPath(head)) ?? []) {
        const to = target && (isFolded ? target.folded : target.path);
        out.push(to === null ? null : to ? to + path.slice(head.length) : path.slice(head.length + 1));
      }
      if (end < 0) return out;
    }
  }

  /** An entry and every path it leads to. Cased as on disk, because the CLI's rules are matched by exact spelling. */
  function withTargets(entry: string): string[] {
    const out = new Set([entry]);
    let level = [entry];
    for (let hop = 0; linkTargets.size && level.length && hop < MAX_HOPS && out.size < MAX_PATHS; hop++) {
      level = level.flatMap((p) => follow(p, false)).filter((p): p is string => p !== null && !out.has(p));
      for (const p of level) out.add(p);
    }
    return [...out];
  }

  function isExcluded(path: string): boolean {
    if (isLockData(path)) return true;
    refreshEntries();
    return reaches(path, folded);
  }

  /** Whether a path is, or leads to, one of the folded entries or lock data. A path that leaves the vault or has no end counts too. */
  function reaches(path: string, entries: readonly string[]): boolean {
    const hit = (p: string) => isLockData(p) || entries.some((e) => isInside(p, e));
    const start = foldPath(path);
    if (hit(start)) return true;
    if (!linkTargets.size) return false;
    const seen = new Set([start]);
    let level = [start];
    for (let hop = 0; hop < MAX_HOPS && seen.size < MAX_PATHS; hop++) {
      const next: string[] = [];
      for (const p of level.flatMap((l) => follow(l, true))) {
        if (p === null || hit(p)) return true;
        if (seen.has(p)) continue;
        seen.add(p);
        next.push(p);
      }
      if (!next.length) return false;
      level = next;
    }
    return true;
  }

  /**
   * The required paths, each also as the vault spells it now: a rename that changes only the case, or an
   * entry typed in another case, leaves a stored spelling that the CLI's rules would not match.
   */
  function spelled(): string[] {
    refreshEntries();
    const byFolder = new Map<string, Map<string, string[]>>();
    const children = (folder: string) => {
      let names = byFolder.get(folder);
      if (!names) {
        byFolder.set(folder, (names = new Map()));
        for (const { path } of app.vault.childrenOf(folder)) {
          const key = foldPath(basename(path));
          names.set(key, [...(names.get(key) ?? []), path]);
        }
      }
      return names;
    };
    const inVault = (path: string) => path.split('/').reduce<string[]>((found, name) => found.flatMap((f) => children(f).get(foldPath(name)) ?? []), ['']);
    return [...new Set(required.flatMap((e) => [e, ...inVault(e)]))].filter((e) => foldPath(e) !== TRASH);
  }

  /**
   * Names under which links make excluded files reachable, also through several links in a row. A link to a
   * folder above itself gives endless names, so the list ends after some rounds or at the limit, one name past it.
   */
  function aliases(own: string[]): { names: string[]; beyond: string[] } {
    const covered = [TRASH, ...own];
    const names = new Set<string>();
    const add = (path: string, to: string[]) => {
      // The rule for an excluded folder already covers the links inside it.
      if (names.has(path) || covered.some((e) => isInside(path, e))) return;
      names.add(path);
      to.push(path);
    };
    let found: string[] = [];
    for (const { path, target } of links) if (target !== null && isExcluded(path)) add(path, found);
    const partly = links.flatMap(({ path, target }) =>
      target === null || names.has(path) || covered.some((e) => isInside(path, e)) ? [] : [{ path, folded: foldPath(target), depth: target ? target.split('/').length : 0 }],
    );
    let sources = covered;
    for (let round = 0; names.size <= MAX_PATHS; round++) {
      for (const e of sources) {
        const key = foldPath(e);
        for (const l of partly) {
          if (names.size > MAX_PATHS) break;
          if (isInside(key, l.folded)) add(`${l.path}/${e.split('/').slice(l.depth).join('/')}`, found);
        }
      }
      if (!found.length) break;
      if (round === MAX_ALIAS_ROUNDS) {
        const beyond = new Set(found);
        return { names: [...names].filter((n) => !beyond.has(n)).sort(), beyond: found.sort() };
      }
      sources = found;
      found = [];
    }
    return { names: [...names].sort(), beyond: [] };
  }

  function split(): { paths: string[]; unprotected: ReturnType<Exclusion['unprotected']> } {
    const own = spelled();
    const { names, beyond } = aliases(own);
    const usable = names.filter((p) => !UNSAFE_IN_RULE.test(p));
    const room = Math.max(0, MAX_PATHS - own.length);
    const kept = new Set(usable.slice(0, room));
    // Links that leave the vault hide no excluded file, and the policy judges them itself, so they take what room is left.
    const outside = links.flatMap((l) => (l.target === null && !UNSAFE_IN_RULE.test(l.path) && !own.includes(l.path) ? [l.path] : []));
    const left = [...names.filter((p) => !kept.has(p)), ...beyond];
    const byUser = required.map(foldPath);
    const excluded = left.filter((p) => reaches(p, byUser));
    return {
      paths: [...own, ...[...kept, ...outside.sort().slice(0, room - kept.size)].sort()],
      unprotected: { excluded, trash: left.filter((p) => !excluded.includes(p)) },
    };
  }

  // An excluded file stays excluded when the app renames or moves it or a folder above it.
  const offRename = app.vault.on('rename', (entry, old) => {
    const from = foldPath(old);
    const depth = old.split('/').length;
    consent.update(({ exclude }) => {
      const next = exclude.map((e) => {
        if (!isInside(foldPath(e), from)) return e;
        const parts = e.split('/');
        const head = parts.slice(0, depth).join('/');
        // Another file, whose name differs only in case, is the one that was excluded.
        if (head !== old && app.vault.exists(head)) return e;
        return [entry.path, ...parts.slice(depth)].join('/');
      });
      return next.some((e, i) => e !== exclude[i]) ? { exclude: next } : null;
    });
  });

  return {
    isExcluded,
    setLinks(next) {
      links = next;
      linkTargets = new Map();
      for (const { path, target } of next) {
        const key = foldPath(path);
        linkTargets.set(key, [...(linkTargets.get(key) ?? []), target === null ? null : { path: target, folded: foldPath(target) }]);
      }
      source = undefined;
    },
    paths: () => split().paths,
    policy() {
      locksChanged();
      return [...new Set([...consent.consent().exclude, ...lockRoots()])].sort();
    },
    unprotected: () => split().unprotected,
    holds(folder) {
      refreshEntries();
      const key = foldPath(folder);
      return folded.slice(1).some((e) => isInside(e, key));
    },
    names() {
      refreshEntries();
      const aliasing = () => links.filter((l) => l.target !== null && isExcluded(l.path)).map((l) => l.path);
      return (lastParts ??= [...new Set([...required, ...aliasing()].map((p) => basename(foldPath(p))))]);
    },
    climbsIntoExcluded(path) {
      if (!linkTargets.size || !path.includes('..')) return false;
      // More than one when links differ only in case.
      let places: string[][] = [[]];
      for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
          places = places.map((p) => p.slice(0, -1));
          continue;
        }
        const next: string[][] = [];
        for (const place of places) {
          const here = [...place, part];
          for (const target of linkTargets.get(foldPath(here.join('/'))) ?? [{ path: here.join('/') }]) {
            if (target === null) return true;
            next.push(target.path.split('/').filter(Boolean));
          }
        }
        if (next.length > MAX_PATHS) return true;
        places = next;
      }
      return places.some((p) => isExcluded(p.join('/')));
    },
    active() {
      refreshEntries();
      return required.length > 0;
    },
    dispose() {
      offRename();
      target?.removeEventListener(LOCK_ROOTS_EVENT, setLocksChanged);
      target?.removeEventListener('storage', onStorage);
    },
  };
}
