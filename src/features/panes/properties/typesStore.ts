import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { parseTypeOverrides, serializeTypeOverrides, TYPES_FILE, type TypeOverrides } from './typeLogic';

export interface TypesStore {
  /** Lowercased property name -> type id. Reactive. */
  overrides: Accessor<Record<string, string>>;
  setType(name: string, type: string): Promise<void>;
  renameType(from: string, to: string): Promise<void>;
  dispose(): void;
}

const stores = new WeakMap<App, TypesStore>();

export function typesStore(app: App): TypesStore {
  let s = stores.get(app);
  if (s) return s;
  const [state, setState] = createSignal<TypeOverrides>({ types: {}, rest: {} });
  let loaded: Promise<void>;
  let disposed = false;
  loaded = (async () => {
    try {
      if (await app.fs.stat(TYPES_FILE)) setState(parseTypeOverrides(await app.fs.readText(TYPES_FILE)));
    } catch (err) {
      console.warn('types.json is unreadable', err);
    }
  })();
  // The file is only written when the user changes a type, so a read failure never overwrites it.
  const write = async (next: TypeOverrides) => {
    await loaded;
    if (disposed) return;
    setState(next);
    try {
      await app.fs.writeText(TYPES_FILE, serializeTypeOverrides(next));
    } catch (err) {
      console.error('could not save property types', err);
      app.ui.notice('Could not save the property type', { kind: 'error' });
    }
  };
  s = {
    overrides: () => state().types,
    async setType(name, type) {
      await loaded;
      await write({ ...state(), types: { ...state().types, [name.toLowerCase()]: type } });
    },
    async renameType(from, to) {
      await loaded;
      const types = { ...state().types };
      const f = from.toLowerCase();
      if (!(f in types)) return;
      types[to.toLowerCase()] = types[f];
      delete types[f];
      await write({ ...state(), types });
    },
    dispose() {
      disposed = true;
      stores.delete(app);
    },
  };
  stores.set(app, s);
  return s;
}
