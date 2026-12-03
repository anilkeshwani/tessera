import type { Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { propertyTypes } from '@/core/metadata/propertyTypes';

export interface TypesStore {
  /** Lowercased property name -> type id. Reactive. */
  overrides: Accessor<Record<string, string>>;
  setType(name: string, type: string): Promise<void>;
  renameType(from: string, to: string): Promise<void>;
  dispose(): void;
}

/** The panes' view of the shared store in `@/core/metadata/propertyTypes`, which the editor's Properties widget also uses. */
export function typesStore(app: App): TypesStore {
  const shared = propertyTypes(app);
  return {
    overrides: shared.overrides,
    setType: (name, type) => shared.set(name, type),
    renameType: (from, to) => shared.rename(from, to),
    // The store outlives this feature because the editor shares it.
    dispose() {},
  };
}
