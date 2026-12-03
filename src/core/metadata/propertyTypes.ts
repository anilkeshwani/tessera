import { createSignal, type Accessor } from 'solid-js';
import type { App } from '../app';
import type { PropertyType } from './types';

/** Vault-wide property type assignments, shared by the Properties widget and the properties panes. */
export const TYPES_FILE = '.tessera/types.json';

const KNOWN: readonly string[] = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime', 'tags', 'aliases'];

export function isKnownPropertyType(v: unknown): v is PropertyType {
  return typeof v === 'string' && KNOWN.includes(v);
}

/** Contents of `.tessera/types.json`. Keys other than `types` are kept in `rest` so writes preserve them. */
export interface TypeOverrides {
  /** Lowercased property name -> type id. Unknown type ids are kept as written. */
  types: Record<string, string>;
  rest: Record<string, unknown>;
}

export function parseTypeOverrides(text: string | null): TypeOverrides {
  const empty: TypeOverrides = { types: {}, rest: {} };
  if (!text) return empty;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return empty;
    const { types, ...rest } = raw;
    const out: Record<string, string> = {};
    if (types && typeof types === 'object') {
      for (const [k, v] of Object.entries(types as Record<string, unknown>)) if (typeof v === 'string') out[k.toLowerCase()] = v;
    }
    return { types: out, rest };
  } catch {
    return empty;
  }
}

export function serializeTypeOverrides(o: TypeOverrides): string {
  return JSON.stringify({ ...o.rest, types: o.types }, null, 2);
}

export interface PropertyTypeStore {
  /** Resolves once the file has been read (or found missing). */
  loaded: Promise<void>;
  /** Lowercased property name -> type id. Reactive (Solid). */
  overrides: Accessor<Record<string, string>>;
  /** The assigned type for `name` (case-insensitive), if it is a known type. */
  get(name: string): PropertyType | undefined;
  /** Assigns a type, or clears the assignment with null, and writes the file. */
  set(name: string, type: string | null): Promise<void>;
  /** Moves an assignment to a new name. No-op when `from` has none. */
  rename(from: string, to: string): Promise<void>;
  /** Called with the new overrides after every change. Returns an unsubscribe function. */
  subscribe(listener: (types: Record<string, string>) => void): () => void;
  /** Re-reads the file, for example after sync replaced it. */
  reload(): Promise<void>;
}

// Keyed per App (one App per open vault), so two vaults never share assignments.
const stores = new WeakMap<App, PropertyTypeStore>();

/** The property type store of `app`'s vault. Created on first use and kept for the App's lifetime. */
export function propertyTypes(app: App): PropertyTypeStore {
  const existing = stores.get(app);
  if (existing) return existing;
  const [state, setState] = createSignal<TypeOverrides>({ types: {}, rest: {} });
  const listeners = new Set<(types: Record<string, string>) => void>();
  const publish = (next: TypeOverrides) => {
    setState(next);
    for (const l of [...listeners]) l(next.types);
  };
  const read = async () => {
    try {
      if (await app.fs.stat(TYPES_FILE)) publish(parseTypeOverrides(await app.fs.readText(TYPES_FILE)));
    } catch (err) {
      console.warn('types.json is unreadable', err);
    }
  };
  const loaded = read();
  // Writes are serialized so a quick second change cannot be overtaken by the first.
  let queue: Promise<void> = loaded;
  const write = (change: (types: Record<string, string>) => Record<string, string> | null) =>
    (queue = queue.then(async () => {
      const types = change({ ...state().types });
      if (!types) return;
      const next = { ...state(), types };
      publish(next);
      try {
        await app.fs.writeText(TYPES_FILE, serializeTypeOverrides(next));
      } catch (err) {
        console.error('could not save property types', err);
        app.ui.notice('Could not save the property type', { kind: 'error' });
      }
    }));

  const store: PropertyTypeStore = {
    loaded,
    overrides: () => state().types,
    get(name) {
      const t = state().types[name.toLowerCase()];
      return isKnownPropertyType(t) ? t : undefined;
    },
    set(name, type) {
      const key = name.toLowerCase();
      return write((types) => {
        if (type === null) {
          if (!(key in types)) return null;
          delete types[key];
        } else {
          if (types[key] === type) return null;
          types[key] = type;
        }
        return types;
      });
    },
    rename(from, to) {
      const f = from.toLowerCase();
      const t = to.toLowerCase();
      return write((types) => {
        if (!(f in types) || f === t) return null;
        types[t] = types[f];
        delete types[f];
        return types;
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reload: () => (queue = queue.then(read)),
  };
  stores.set(app, store);
  return store;
}
